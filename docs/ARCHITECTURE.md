# Architecture

## High-level design

Code Rooms is a small FastAPI application with a static browser frontend and PostgreSQL-backed shared state.

```text
Browser
  ├── HTML / CSS / JavaScript UI
  ├── CodeMirror editor
  ├── Pyodide in a sandboxed iframe (runs Python locally)
  └── HTTP requests
         │
         ▼
FastAPI application (Vercel)
  ├── Room and membership endpoints
  ├── Admin and moderation endpoints
  ├── Shared editor state and run-result endpoints
  ├── Turnstile verification
  └── Rate limiting
         │
         ▼
Neon PostgreSQL
  ├── rooms / members / bans
  ├── app_settings
  ├── runner
  └── hits
```

## Collaboration flow

1. A visitor creates or joins a room.
2. The API validates the request, checks Turnstile, and records membership in PostgreSQL.
3. Browser clients periodically request room state and update their views.
4. Shared editor changes are stored with a version number. A stale write receives a conflict response rather than silently overwriting newer code.
5. Python runs inside the visitor's browser. The browser publishes the resulting status and output to the API, which stores it for other room members.

## Runtime boundaries

The backend does not execute submitted Python. Pyodide runs in a sandboxed iframe in each visitor's browser. The API stores code and client-submitted run results.

This separation avoids running visitor code on the application server, but it does not make browser execution a secure remote-code-execution service. A visitor controls their own browser and can alter client-side behavior or reported output. Do not use displayed output as trusted proof of execution.

## Deployment

Vercel hosts the FastAPI application and static frontend. Neon provides persistent PostgreSQL storage shared by serverless invocations. Cloudflare Turnstile is verified by the backend using the secret key.

Configuration is supplied through environment variables. See the root [README](../README.md) for local setup and deployment instructions.
