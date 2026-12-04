/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{js,ts,jsx,tsx}"],
  theme: {
    extend: {
      colors: {
        obsidian: "#0b0d11",
        graphite: "#12151c",
        charcoal: "#181c26",
        slatepanel: "#1e2431",
        accent: "#38bdf8",
        amberacc: "#f59e0b",
        emeraldacc: "#10b981",
      },
      fontFamily: {
        sans: ["Inter", "system-ui", "-apple-system", "sans-serif"],
        mono: ["JetBrains Mono", "Consolas", "monospace"],
      },
    },
  },
  plugins: [],
};
