# Technology Map

### See how the pieces fit.

Software is easier to learn when the ideas, tools, and dependencies connect. Technology Map gives your technical knowledge a home: an interactive mind map where you can follow concepts from a high level down to the details, and keep useful notes alongside them.

Explore a broad topic, open a branch when you want to go deeper, and return to the center whenever you need the bigger picture. Theory helps organize foundations such as data structures. Practical traces the things you build, from programming through web structure to HTML. Search, breadcrumbs, and topic links make it easy to move between related ideas.

## A map that grows with you

- Explore an expanding network of topics and child branches.
- Pan, pinch to zoom, or use the map controls to find your way around.
- Switch between Theory and Practical while sharing notes for the same topic.
- Read and edit Markdown notes with examples, resources, and related topics.
- Sync note edits through the app and ChatGPT.
- Follow dependency links to see what a topic needs and where it is used.

The goal is to make a growing collection of technical knowledge feel navigable. Instead of gathering disconnected bookmarks and notes, build a map of what you know and how it connects.

## Run locally

Requires Node.js 20 or later.

~~~sh
npm ci
npm run dev
~~~

Open the local URL printed by the development server. The preview uses local SQLite and PostgreSQL-compatible fixtures.

~~~sh
npm test
npm run build
~~~

## Project layout

- `web/` contains the mind map, canvas controls, and note editor.
- `worker/` contains the authenticated API and topic store.
- `supabase/` contains the database schema, scoped read functions, and RPC Edge Function.
- `tests/` contains the project’s automated tests.

## Data and deployment

The hosted app uses ChatGPT sign-in and a dedicated Supabase project to keep map data scoped to its owner. Site and Supabase credentials belong in their respective server-side secret settings. Never commit secret keys, access tokens, or exported user data. See [Supabase setup](supabase/README.md) for the database and deployment workflow.

## License

No open-source license has been added yet. All rights remain with the copyright holder.
