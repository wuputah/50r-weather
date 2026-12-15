# Agent Guidelines

## Verification Before Moving Forward

- Always run `pnpm typecheck` and `pnpm test` after making changes and verify that all checks pass before moving on or considering a task complete.
- If you modify `worker/` files, also run `pnpm worker:typecheck`.
- For changes affecting build output or deployment, run `pnpm build` (or `pnpm build:static` for the Cloudflare Pages static SPA) as well—or run `mise run check` to execute `typecheck`, `test`, and `build` together.
- Never ignore or bypass failing tests; fix the root cause (or update stale test expectations when an intentional behavior/config change is made) before proceeding.
