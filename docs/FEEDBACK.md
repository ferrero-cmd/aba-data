# Setting up feedback

Notes sent from the app go to a small Cloudflare Worker, which files each one as an issue in a private GitHub
repository. The app stays on GitHub Pages at the same address, so nobody's data moves.

**Never put the GitHub token in this repository, in the app or in a chat.** It only goes into Cloudflare.

## 1. A private repository for the notes
GitHub → **New repository** → name it `aba-feedback` → **Private** → Create. (The app's own repository is
public, so the notes can't go there.)

## 2. A token that only works on it
GitHub → your photo → **Settings** → **Developer settings** → **Personal access tokens** → **Fine-grained
tokens** → **Generate new token**:

- **Expiration:** as long as you're comfortable with. Put the date in your calendar.
- **Repository access:** *Only select repositories* → `aba-feedback`
- **Permissions:** Repository → **Issues: Read and write** and **Contents: Read and write** (for
  screenshots). Nothing else.

Copy the token; GitHub shows it once.

## 3. The Worker
1. Create a free account at cloudflare.com and open **Workers & Pages** → **Create application**.
2. Choose GitHub, connect it, and pick the **aba-data** repository.
3. **Project name:** `aba-feedback` (it must match). **Root directory:** `feedback-worker`. **Production
   branch:** `main`. Leave the build command empty and the deploy command as `npx wrangler deploy`. Save and deploy.
4. Open the Worker → **Settings** → **Variables and Secrets** and add two of type **Secret**, then deploy:
   - `GITHUB_TOKEN`: the token from step 2
   - `GITHUB_REPO`: `your-username/aba-feedback`
5. Copy the Worker's address (`https://aba-feedback.<something>.workers.dev`).

The Worker's files have to be on `main` before step 3.

## 4. Turn it on in the app
Put the address in `FEEDBACK_URL` in `js/feedback.js`, bump `VERSION` in `sw.js`, and push. The Feedback
buttons stay hidden until then.

## Good to know
- **Emails:** GitHub normally doesn't email you about things done with your own token. Look for the option to
  include your own updates in GitHub's notification settings, or check the repository's Issues tab.
- **Token expired** (or unused for a year)? New notes wait on each phone. Make a new token, replace `GITHUB_TOKEN`
  in Cloudflare, and they send the next time the app is opened.
- **Screenshots** are saved in the `screenshots` folder of `aba-feedback` and shown in the issue. Boxes people
  draw are part of the picture, so what's underneath never arrives. If something private does get through,
  deleting the file isn't enough: it stays in the repository's history. The sure way is to delete the
  repository and make a new one with the same name (then give the token access to the new one).
- **Moving the app to another address:** change `ALLOWED_ORIGIN` in `feedback-worker/wrangler.toml` too.
- **Spam:** notes are only accepted from the app's web address, with limits on length and how many per minute.
  Someone determined could still fake that. To stop everything at once, delete the token on GitHub.
