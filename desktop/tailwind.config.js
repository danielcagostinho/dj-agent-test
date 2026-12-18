
/** @type {import('tailwindcss').Config} */
export default {
  darkMode: "class",
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      // Layers, bottom to top. Use these names, never raw numbers, for anything
      // that floats: the order is decided here, not by which opened last.
      zIndex: {
        player: "30", // the YouTube/SoundCloud player floating over its slot
        drag: "35", // the frameless window's drag strip along the top
        overlay: "40", // panels over the page: 1001Tracklists, Downloads
        popover: "50", // menus, dropdowns, the search preview
        dialog: "60", // dialogs (a dialog opened from one stacks by DOM order)
        toast: "70", // notifications
      },
      colors: {
        border: "hsl(var(--border))",
        input: "hsl(var(--input))",
        ring: "hsl(var(--ring))",
        background: "hsl(var(--background))",
        foreground: "hsl(var(--foreground))",
        primary: {
          DEFAULT: "hsl(var(--primary))",
          foreground: "hsl(var(--primary-foreground))",
        },
        secondary: {
          DEFAULT: "hsl(var(--secondary))",
          foreground: "hsl(var(--secondary-foreground))",
        },
        muted: {
          DEFAULT: "hsl(var(--muted))",
          foreground: "hsl(var(--muted-foreground))",
        },
        accent: {
          DEFAULT: "hsl(var(--accent))",
          foreground: "hsl(var(--accent-foreground))",
        },
        card: {
          DEFAULT: "hsl(var(--card))",
          foreground: "hsl(var(--card-foreground))",
        },
      },
      keyframes: {
        // A stripe crossing the bar: waiting, with no amount to show yet.
        sweep: {
          from: { transform: "translateX(-100%)" },
          to: { transform: "translateX(500%)" },
        },
        "fade-in": {
          from: { opacity: "0", transform: "translateY(8px)" },
          to: { opacity: "1", transform: "translateY(0)" },
        },
        "fade-out": {
          from: { opacity: "1" },
          to: { opacity: "0" },
        },
        // Opacity only: a transform on an ancestor would re-anchor position:fixed
        // children. And it must not keep its value once done ("backwards", not
        // "both"): a held animation makes the app's frame a stacking context, so
        // the set player's video (outside it) would cover the Downloads panel.
        appear: {
          from: { opacity: "0" },
          to: { opacity: "1" },
        },
      },
      animation: {
        sweep: "sweep 1.4s ease-in-out infinite",
        "fade-in": "fade-in 250ms ease-out both",
        "fade-out": "fade-out 150ms ease-in both",
        appear: "appear 300ms ease-out backwards",
      },
      borderRadius: {
        lg: "var(--radius)",
        md: "calc(var(--radius) - 2px)",
        sm: "calc(var(--radius) - 4px)",
      },
    },
  },
  plugins: [],
};
