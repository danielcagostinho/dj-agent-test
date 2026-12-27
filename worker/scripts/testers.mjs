#!/usr/bin/env node
// Make and manage tester accounts, and read their usage and reports.
//
//   node scripts/testers.mjs add <username> [note]   new account; prints its password once
//   node scripts/testers.mjs reset <username>        new password (ends their sign-ins)
//   node scripts/testers.mjs disable|enable <username>
//   node scripts/testers.mjs remove <username>       delete them, their usage and reports
//   node scripts/testers.mjs list                    everyone: last seen, app, last 7 days
//   node scripts/testers.mjs usage <username> [days] requests per day by kind
//   node scripts/testers.mjs reports [username]      recent problem reports
//   node scripts/testers.mjs report <id>             one report; its logs saved to a file
//
// Talks to the D1 database through wrangler (your own login). Add --local to
// use wrangler's local copy instead of the real one.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { USERNAME, hashPassword, newPassword, newSalt } from "../src/auth.mjs";

const DB = "dj-agent-testers";
const args = process.argv.slice(2);
const local = args.includes("--local");
const [cmd, ...rest] = args.filter((a) => a !== "--local");

const quote = (s) => `'${String(s).replace(/'/g, "''")}'`;

function sql(command) {
  const out = execFileSync(
    "npx",
    [
      "wrangler",
      "d1",
      "execute",
      DB,
      local ? "--local" : "--remote",
      "--json",
      "--command",
      command,
    ],
    {
      cwd: new URL("..", import.meta.url),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "inherit"],
    },
  );
  return JSON.parse(out)[0]?.results ?? [];
}

function name(u) {
  const n = String(u ?? "")
    .trim()
    .toLowerCase();
  if (!USERNAME.test(n)) {
    console.error("usernames: 2-32 of a-z, 0-9, dot, dash, underscore");
    process.exit(1);
  }
  return n;
}

function table(rows) {
  if (!rows.length) return console.log("(none)");
  console.table(rows);
}

async function main() {
  switch (cmd) {
    case "add": {
      const u = name(rest[0]);
      const password = newPassword();
      const salt = newSalt();
      const hash = await hashPassword(password, salt);
      sql(
        `INSERT INTO testers (username, salt, hash, note, created_at) VALUES (${quote(u)}, ${quote(salt)}, ${quote(hash)}, ${quote(rest.slice(1).join(" "))}, ${quote(new Date().toISOString())})`,
      );
      console.log(
        `Made ${u}. Send them:\n  username: ${u}\n  password: ${password}`,
      );
      console.log(
        "(The password isn't stored anywhere you can read it again: reset makes a new one.)",
      );
      break;
    }
    case "reset": {
      const u = name(rest[0]);
      const password = newPassword();
      const salt = newSalt();
      const hash = await hashPassword(password, salt);
      sql(
        `UPDATE testers SET salt = ${quote(salt)}, hash = ${quote(hash)}, token_gen = token_gen + 1 WHERE username = ${quote(u)}`,
      );
      console.log(
        `New password for ${u}: ${password}\n(They're signed out everywhere.)`,
      );
      break;
    }
    case "disable":
    case "enable": {
      const u = name(rest[0]);
      sql(
        `UPDATE testers SET disabled = ${cmd === "disable" ? 1 : 0} WHERE username = ${quote(u)}`,
      );
      console.log(`${u} ${cmd}d (takes effect within a minute).`);
      break;
    }
    case "remove": {
      const u = name(rest[0]);
      for (const table of ["usage", "reports", "tracklists", "testers"]) {
        sql(`DELETE FROM ${table} WHERE username = ${quote(u)}`);
      }
      console.log(`Removed ${u}, their usage, reports and shared tracklists.`);
      break;
    }
    case "list": {
      const since = new Date(Date.now() - 7 * 86_400_000)
        .toISOString()
        .slice(0, 10);
      table(
        sql(
          `SELECT t.username, t.disabled, t.note, substr(t.last_seen, 1, 16) AS last_seen, t.client,
             (SELECT COALESCE(SUM(count), 0) FROM usage u WHERE u.username = t.username AND u.day >= ${quote(since)}) AS requests_7d,
             (SELECT COUNT(*) FROM reports r WHERE r.username = t.username) AS reports
           FROM testers t ORDER BY t.last_seen DESC`,
        ),
      );
      break;
    }
    case "usage": {
      const u = name(rest[0]);
      const days = Number(rest[1]) || 14;
      const since = new Date(Date.now() - days * 86_400_000)
        .toISOString()
        .slice(0, 10);
      table(
        sql(
          `SELECT day, kind, count FROM usage WHERE username = ${quote(u)} AND day >= ${quote(since)} ORDER BY day DESC, kind`,
        ),
      );
      break;
    }
    case "reports": {
      const where = rest[0] ? `WHERE username = ${quote(name(rest[0]))}` : "";
      table(
        sql(
          `SELECT id, username, substr(created_at, 1, 16) AS at, client, problem, substr(note, 1, 60) AS note, length(logs) AS log_chars
           FROM reports ${where} ORDER BY id DESC LIMIT 30`,
        ),
      );
      break;
    }
    case "report": {
      const id = Number(rest[0]);
      const [r] = sql(`SELECT * FROM reports WHERE id = ${id}`);
      if (!r) return console.log("no such report");
      console.log(
        `#${r.id} from ${r.username} at ${r.created_at} (${r.client})`,
      );
      console.log(`Problem: ${r.problem}\n\n${r.note || "(no note)"}`);
      if (r.logs) {
        const file = `report-${r.id}.log`;
        writeFileSync(file, r.logs);
        console.log(`\nLogs (${r.logs.length} characters) saved to ${file}`);
      }
      break;
    }
    default:
      console.log(
        "usage: node scripts/testers.mjs add|reset|disable|enable|remove|list|usage|reports|report … [--local]",
      );
  }
}

await main();
