# 0001: Build on Codeflow

Date: 2026-12-30.

The first version of Throughline forked CodeBoarding. Only its analysis was reused, so the web app was built from
nothing and looked far behind Codeflow, the tool this project set out to improve on.

| Option | For | Against |
| --- | --- | --- |
| Keep our own app and improve it | We can explain every line | A long way behind on looks and features |
| **Fork Codeflow and add Trace, Ripple and Ask** | Opening repos, themes and ten other views already work | One 18,000-line HTML file, mostly written by someone else |

**Chosen by the owner:** fork Codeflow.

What it changed:

- **No server for the analysis.** Codeflow runs in the browser, so our engine does too: TypeScript itself runs in a web
  worker on the repo's files. The old Python API is not needed, and code stays on the visitor's computer.
- **No node_modules.** A repo opened from a link has none. Convex's types are supplied with the app, because a Convex id
  names its table only in its type. Without them 103 of 178 database steps were found; with them, all 178.
- **Our code is kept apart**, in `throughline/`, joined to `index.html` by a few small hooks, so it is clear who wrote
  what and Codeflow's updates can still be merged.

Measured on raqam-ai, 220 files: about 2 seconds and 420 MB in Node, and about 4 seconds from choosing the ZIP file to
seeing the map in a browser.
