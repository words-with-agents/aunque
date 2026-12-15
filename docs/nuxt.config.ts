export default defineNuxtConfig({
  modules: ["@vite-hub/docs/nuxt"],
  docs: {
    dir: "../content",
    base: "/",
    site: { name: "Aunque", url: "https://evenif.wordswithagents.com", logo: "/venn.svg" },
    mcp: false,
    ogImage: false,
    github: { repo: "words-with-agents/evenif", dir: "content" },
    socials: [{ label: "Words with Agents on Discord", icon: "i-simple-icons-discord", to: "https://chat.wordswithagents.com" }],
  },
  // Let ViteHub prerender /raw/*.md for the static Copy page action.
  agentDiscovery: { source: "auto" },
  vite: { build: { rolldownOptions: { output: { minifyInternalExports: false } } } },
  app: { head: { htmlAttrs: { lang: "en" } } },
  nitro: {
    publicAssets: [{ dir: "../site", ignore: ["*.mjs", "**/*/*", ".*"] }],
    prerender: { autoSubfolderIndex: true, ignore: [/^\/$/] },
  },
  compatibilityDate: "2026-11-01",
});
