# Glow Routine server

Handles Instagram sign-in, partner pairing, the shared alarm schedule and backup ring notifications. No dependencies, Node 20+.

Run tests: `npm test`. Run locally: `npm start`.

## Deploy (example: Render.com)
1. Push this folder to a GitHub repo.
2. On Render: New > Web Service > the repo. Runtime Docker. Add a Disk mounted at `/data` (data is stored in `/data/data.json`; without a disk, pairings are lost on each restart).
3. Set environment variables:
   - `PUBLIC_URL` = your service URL, for example `https://glow-server.onrender.com`
   - `IG_APP_ID` and `IG_APP_SECRET` (step below)
4. Put the URL in the app's `app.json` as `extra.apiUrl`.

Railway and Fly.io work the same way with the Dockerfile and a volume.

## Instagram sign-in setup (Meta)
Instagram only allows sign-in for Business or Creator accounts. Personal accounts cannot sign in. Switching an account to Creator is free in Instagram settings.
1. Go to developers.facebook.com, create an app, and add the product "Instagram" with "API setup with Instagram login".
2. Under Business login settings, add this redirect URL: `https://YOUR-SERVER/auth/instagram/callback`
3. Copy the Instagram app ID and secret into `IG_APP_ID` and `IG_APP_SECRET`.
4. While the app is in development mode, add both accounts under App roles > Instagram testers and accept the invites in Instagram (Settings > Apps and websites > Tester invites). Only testers can sign in until Meta approves the app.
5. To let anyone sign in, submit the `instagram_business_basic` permission for Meta app review.

## Testing without Instagram
Set `ALLOW_UNVERIFIED=1` and leave the Instagram variables empty. The app then shows a plain handle box. Handles are not verified, so use this for testing only.

## Limits
- Data is a JSON file, fine for a few hundred people. Move to a database before a public launch.
- Anyone who knows two handles can try to pair as them in test mode. With Instagram sign-in on, handles are verified.
