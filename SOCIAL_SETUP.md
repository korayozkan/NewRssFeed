# Social account connections

The Instagram, TikTok, and Pinterest connectors are per-user OAuth connections. Provider access and refresh tokens are stored in the `social_connections` table and are only read by the Cloudflare Worker with its Supabase service-role key. The browser receives the connected profile and feed items, never the provider tokens.

## One-time setup

1. For an existing app, run `supabase/social_connections_setup.sql` in the Supabase SQL Editor. For a brand-new database, use `supabase/schema.sql`. This adds `platform` and `provider` to feeds and creates the locked-down token table.
2. Set these Worker variables in Cloudflare. `SOCIAL_REDIRECT_URI` must exactly match the deployed callback file and each provider's registered redirect URI. `APP_ORIGINS` is a comma-separated list of site origins, without paths.

   - `APP_ORIGINS`
   - `SOCIAL_REDIRECT_URI` (for example, `https://your-site.example/oauth-callback.html`)
   - `SUPABASE_URL`
   - `SUPABASE_ANON_KEY`
   - `INSTAGRAM_APP_ID`
   - `TIKTOK_CLIENT_KEY`
   - `PINTEREST_APP_ID`
   - `META_GRAPH_VERSION` (currently `v26.0`)

3. Add these as **Worker secrets**, never as browser variables or committed files:

   - `SUPABASE_SERVICE_ROLE_KEY`
   - `INSTAGRAM_APP_SECRET`
   - `TIKTOK_CLIENT_SECRET`
   - `PINTEREST_APP_SECRET`

4. In the local, ignored `env.js`, set the three public app IDs and the existing Supabase and Worker URLs:

   - `ENV_INSTAGRAM_APP_ID`
   - `ENV_TIKTOK_CLIENT_KEY`
   - `ENV_PINTEREST_APP_ID`
   - `ENV_SUPABASE_URL`, `ENV_SUPABASE_ANON_KEY`, and `ENV_CF_WORKER_URL`

5. Register the exact callback URL above in each provider app. Instagram must be configured for Instagram Login and the connected account must be Creator or Business. TikTok needs Login Kit and Display API with `user.info.basic` and `video.list` approved. Pinterest needs API access with `boards:read`, `pins:read`, and `user_accounts:read`.
6. Deploy the updated Worker and site. Each signed-in app user can then connect their own profiles from **+ Sosyal hesap**.

YouTube, Medium, and GitHub use their public channel/profile/repository feeds and can be added from the same window. Reddit's RSS endpoint is scheduled to stop working on November 13, 2026; the current RSS connection is temporary.
