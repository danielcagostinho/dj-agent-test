// Exercise desktop components against deterministic, in-memory responses.
const { chromium } = require("playwright");
const { buildSync } = require("esbuild");
const assert = require("node:assert/strict");
const code = buildSync({
  stdin: {
    resolveDir: process.cwd(),
    loader: "tsx",
    contents: `
import { createRoot } from "react-dom/client";
import { useState } from "react";
import { OnboardingView } from "@/features/settings/Onboarding";
import { useShorterCuts, trashShorterCuts } from "@/features/staging/replace";
function Probe(){
 const [title,change]=useState("First");
 const f={artist:"Nova",title,version:"Extended Mix"};
 const targets=useShorterCuts(f);
 return <><input id="title" value={title} onChange={e=>change(e.target.value)}/>
 <output>{targets[0]?.path}</output>
 <button id="replace" onClick={()=>trashShorterCuts(targets,f)}>Replace</button>
 <OnboardingView steps={["account"]} onFinish={()=>{}}/></>
}
createRoot(document.querySelector("#root")).render(<Probe/>)
`,
  },
  bundle: true,
  write: false,
  jsx: "automatic",
  alias: { "@": require("node:path").resolve("src") },
  define: { __APP_VERSION__: '"0.0.0"' },
}).outputFiles[0].text;
(async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(3000);
    await page.setContent('<div id="root"></div>');
    await page.evaluate(() => {
      let account = 0;
      window.trashed = [];
      window.djAgent = {
        trashLibraryFile: async (path) => {
          window.trashed.push(path);
          return true;
        },
      };
      window.fetch = async (url) => {
        if (url.endsWith("/api/account"))
          return account++
            ? Response.json({ signed_in: true, username: "Test" })
            : new Response("", { status: 503 });
        if (url.includes("/shorter-cuts?")) {
          const title = new URL(url).searchParams.get("title");
          return Response.json({
            files: [{ path: window.changed ? "Other" : title }],
          });
        }
        throw new Error("Unexpected URL " + url);
      };
    });
    await page.addScriptTag({ content: code });
    await page
      .locator("output")
      .getByText("First")
      .or(page.locator("output", { hasText: "First" }))
      .first()
      .waitFor();
    await page.fill("#title", "Second");
    assert.equal(await page.locator("output").textContent(), "");
    await page.locator("output", { hasText: "Second" }).waitFor();
    await page.evaluate(() => (window.changed = true));
    await page.click("#replace");
    await page.getByRole("button", { name: "Retry" }).click();
    await page.getByText(/Signed in as Test/).waitFor();
    assert.deepEqual(await page.evaluate(() => window.trashed), []);
    console.log("Verified replacement invalidation and account recovery");
  } finally {
    await browser.close();
  }
})();
