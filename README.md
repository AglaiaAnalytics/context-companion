# Context Companion

A standalone, single-user, mobile-first, read-only PWA for browsing a private GitHub repository on iPhone and copying structured architectural context + questions to your clipboard.

- **Zero backend / zero build step:** Pure static HTML, CSS, and vanilla JS.
- **Zero external dependencies:** No CDNs, no analytics, no third-party scripts.
- **Strict read-only scope:** Performs only `GET` requests to `https://api.github.com`.
- **High-Level Focus Cards:** One-tap selection profiles (**System Overview**, **Database & State**, **Services & Workflows**, **Plan a New Feature**) tuned for mobile architectural questions.
- **High-Level Outline vs. Full Code:** Summarizes Python modules to imports, models, route decorators, signatures, and docstrings (~85% smaller) while keeping YAML registries and SQL schemas in full, or switches to raw full code anytime.
- **Collapsible Custom File Explorer:** Expand **Customize Files** when you want path search, directory tree checkboxes, presets, or read-only file previews.

## 1. Create a Read-Only Fine-Grained PAT

1. In GitHub, open **Settings → Developer settings → Personal access tokens → Fine-grained tokens**.
2. Click **Generate new token**.
3. Set **Repository access** to **Only select repositories** and choose your single target repository.
4. Under **Repository permissions**, set **Contents** to **Read-only** (leave everything else as *No access*).
5. Generate and copy the token (`github_pat_...`).

## 2. Host via GitHub Pages

Push this folder to its own dedicated GitHub repository (public or private, depending on your GitHub plan for Pages):

```bash
cd /path/to/aglaia-context-companion
git init
git add .
git commit -m "Initial standalone read-only context companion"
git branch -M main
git remote add origin https://github.com/<your-username>/<companion-repo>.git
git push -u origin main
```

Then in that companion repository on GitHub:

1. Open **Settings → Pages**.
2. Under **Build and deployment**, select **Deploy from a branch**.
3. Choose `main` and `/ (root)`, then click **Save**.
4. Wait ~1 minute for your HTTPS URL (`https://<your-username>.github.io/<companion-repo>/`).

## 3. Add to iPhone Home Screen

1. Open your GitHub Pages URL in **Safari** on your iPhone.
2. Tap **Share** (`↑`) → **Add to Home Screen** → **Add**.
3. Launch **Context** from your Home Screen.
4. Enter your GitHub **Owner**, **Repository**, optional **Branch**, and your **Fine-Grained PAT**, then tap **Connect & Load Tree**.

## 4. Security Architecture

- **No hardcoded secrets or targets:** Repository owner, name, branch, and PAT are entered at runtime and stored only in your browser's `localStorage`.
- **Content Security Policy:** `index.html` enforces `default-src 'none'; script-src 'self'; style-src 'self'; connect-src https://api.github.com`.
- **No Service Worker caching:** Private repository contents are kept strictly in memory for the active session and never persisted to Cache Storage.
- **XSS-safe DOM rendering:** All repository paths and file contents are inserted via `textContent` and safe DOM APIs (never `innerHTML`).
- **One-tap reset:** Tap **Clear Credentials / Reset** in Settings at any time to wipe `localStorage` and clear all in-memory file data.
