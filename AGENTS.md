# AGENTS.md

## Working rules
- Keep tasks small.
- Read only the files needed.
- Commit only files you changed.
- Run relevant checks and show output.

## Current work note
- `emoji_battle` step 5 is unfinished.
- Do not move, delete, or edit `backend/app/modules/emoji_battle/coordinator.py` except in a task to finish step 5.

## Check commands (from `README.md`)
- Backend (from `backend/`, venv active):
  - `pytest`
  - `ruff check .`
  - `ruff format --check .`
  - `mypy`
  - `alembic current`
- Frontend (from `frontend/`):
  - `npm test`
  - `npm run lint`
  - `npm run format:check`
  - `npm run typecheck`
  - `npm run build`
  - `npm run format` (applies Prettier)
  - `npm run test:e2e`
