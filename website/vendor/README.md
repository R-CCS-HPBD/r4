# Vendored diagram renderer

- **Package:** Mermaid 11.12.0
- **License:** MIT; the unmodified license is in `mermaid-11.12.0.LICENSE.txt`.
- **Source:** https://cdn.jsdelivr.net/npm/mermaid@11.12.0/dist/mermaid.min.js
- **Package integrity:** `sha512-ZudVx73BwrMJfCFmSSJT84y6u5brEoV8DOItdHomNLz32uBjNrelm7mg95X7g+C6UoQH/W6mBLGDEDv73JdxBg==`
- **Downloaded file SHA-256:** `07e37dfa97b337ccc85365d57eddf99b9706f09db3b59b260d0333b23b343c4b`

The browser bundle is vendored so diagrams do not depend on a CDN, hosted font,
network connection or runtime package installation. `website/diagrams.js`
initializes it with strict security settings and renders each figure separately,
preserving the Mermaid source as a non-JavaScript fallback.
