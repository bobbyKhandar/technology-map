# Technology Map

A private, ChatGPT-authenticated 2D mind map for software engineering concepts, tools, and dependencies. Topics have shared Markdown notes, revisions, search, and Theory and Practical views. The interactive canvas supports branch expansion, panning, pinch zoom, and full-screen navigation.

## Run locally

Requires Node.js 20 or later.

~~~sh
npm ci
npm test
npm run dev
~~~

Open the local URL printed by the development server. The preview uses local SQLite and PostgreSQL-compatible fixtures. To create a production build, run `npm run build`.

## Architecture

- `web/` contains the responsive mind map and note editor.
- `worker/` contains the authenticated API and map store.
- `supabase/` contains the owner scoped schema, SQL read functions, and RPC Edge Function.
- `tests/` contains the API, database, editor, and canvas tests.

The published Site and Supabase schema are configured separately. Never commit environment variables, Supabase API keys, or exported user data. See [Supabase setup](supabase/README.md) for the private database and Site deployment workflow.

## License

No open source license is included yet. All rights remain with the copyright holder.
