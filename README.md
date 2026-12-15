# flextile viewer

A viewer for flextiles: tilings with parameters. It shows a gallery of a
collection, and each flextile with sliders, presets, pan and zoom. Every view has
a shareable URL.

- `https://flextile.github.io/` shows the [flextile/examples](https://github.com/flextile/examples) collection.
- `https://flextile.github.io/?repo=owner/name` shows the collection in that GitHub repo.
- `https://flextile.github.io/?repo=owner/name@v1` pins a tag, branch or commit.
- `https://flextile.github.io/?user=owner` is short for `?repo=owner/flextiles`.

A collection is a repo with a `flextiles.json` manifest at its root. See the
contract spec for the module and manifest formats.

The viewer loads collections through jsDelivr. jsDelivr caches branch URLs for
hours, so the viewer first asks GitHub's API which commit the branch points to,
then loads that exact commit: a push shows up on the next page load. **Copy
link** pins the commit too, so a shared link keeps showing the version you saw.

## Files

| File | Role |
| --- | --- |
| `index.html`, `style.css` | The page. |
| `app.js` | Viewer: manifest loading, gallery, controls, drawing, chunk cache, URLs. |
| `sandbox.html` | Runs flextile code, isolated from the viewer. |
| `dev/examples/` | A copy of flextile/examples, used only when the viewer runs on localhost, for offline testing. |

## Security model

Flextile modules are other people's code, so the viewer never runs them itself.
`sandbox.html` is loaded in `<iframe sandbox="allow-scripts">` without
`allow-same-origin`, so it has an opaque origin: no access to this page, its
storage or its cookies. Each module runs in its own worker inside that iframe.
A call that takes more than 2 seconds is stopped by terminating the worker.

Both pages set a Content-Security-Policy. Modules can load code only from
`cdn.jsdelivr.net`, and can't make other network requests.

## Developing a flextile

Use **Open file…** (or drag a `.js` file onto the page) to view a module from
your computer before it's in a repo. Local files can't use relative imports.

## Running locally

Any static server works, for example:

    python3 -m http.server 8000

then open <http://localhost:8000/>. On localhost the viewer shows the copy in
`dev/examples/` unless you add `?repo=...`.

## Deploying

Push these files to the root of the `flextile/flextile.github.io` repo and turn on
GitHub Pages (Settings → Pages → Deploy from a branch → `main`, `/ (root)`).
