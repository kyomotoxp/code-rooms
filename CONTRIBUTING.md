# Contributing

Thanks for your interest in improving Code Rooms!

## Before you start

- Check existing issues before starting a large change.
- For substantial changes, open an issue first to discuss the approach.
- Keep pull requests focused and explain the reason for the change.

## Local development

1. Fork and clone the repository.
2. Create a Python virtual environment.
3. Install dependencies with `python -m pip install -r requirements.txt`.
4. Configure a local `.env` using `.env.example`.
5. Use a development Neon database and apply `migrate.sql` only when setting up a new database.
6. Start the app with `python -m uvicorn main:app --reload`.

## Pull requests

Please include:

- A clear description of the change.
- Steps to reproduce a bug or verify a feature.
- Screenshots or a short recording for visible UI changes, when useful.
- Notes about any environment-variable or database migration changes.

## Safety

Never include credentials, database dumps, private user data, or real `.env` files in commits or issues. Remember that the Python runner executes code in the visitor's browser; do not introduce server-side execution of untrusted code without a separate security design.
