<p align="center"><img src="docs/design/logo/swarm-keeper-mark.svg" width="96" alt="Swarm Keeper"></p>

# Swarm Keeper

A family archive you run yourself: photos, videos and documents in one place, with access for the whole family. One installation serves several families, on your own server or in the cloud.

- **Families and roles.** Invite-only sign-up and passkeys. Roles are owner, admin, member and viewer; one person can belong to several families.
- **Photo timeline.** A justified timeline with albums, people and personal favorites.
- **Faces.** The archive finds faces and groups the ones that look alike, on your own server; the family says who they are.
- **Documents.** Document scans with OCR search and expiry tracking.
- **Uploads.** Uploads resume after interruptions and skip duplicates; the native app adds auto-upload from phones.
- **Two languages.** English and Russian from day one, with compact and large interface sizes.
- **Your data stays yours.** Originals are never modified, and the export format is open: originals plus JSON/XMP sidecars.

> **Status:** in development. The architecture and the design system are specified in [`docs/`](docs/).

## Documentation

- [Backend architecture](docs/architecture/backend.md): modular monolith, storage, data model, API contract.
- [Authentication](docs/architecture/authentication.md): Better Auth, invitations, roles, security.
- [Frontend architecture](docs/architecture/frontend.md): Angular 22, state, gallery, uploads.
- [Languages](docs/architecture/i18n.md): English and Russian across every layer.
- [Design system](docs/design/README.md): tokens, glossary, components, logo.

## Set-up for development

Needs Node 26, pnpm 12, Docker and perl.

```
pnpm install
pnpm models:fetch     # the face recognition models, 289 MB
pnpm infra:up         # PostgreSQL, S3 storage and a mail catcher in Docker
pnpm db:migrate
```

Then create the first owner and start the API, the worker and the web app; the commands and settings are in [`CLAUDE.md`](CLAUDE.md) and [`.env.example`](.env.example).

The face models are InsightFace's `buffalo_l`, **licensed for non-commercial research only**. They are downloaded from the authors' release and are not part of this repository. Without them everything else works, and photos wait to be looked at.

## Stack

| Layer | Choice |
| --- | --- |
| API and workers | NestJS (Express) + TypeScript, pg-boss |
| Data | PostgreSQL (RLS, full-text search, pg_trgm), S3-compatible object storage |
| Media processing | sharp, ffmpeg, exiftool, pdf.js, tesseract.js, onnxruntime (faces) |
| Authentication | Better Auth (passkeys, 2FA, organizations) |
| Web | Angular 22, Angular Material (M3), NgRx SignalStore, Transloco |
| Deployment | Undecided: the apps run anywhere Node, PostgreSQL and S3-compatible storage do |
| Monorepo | pnpm workspaces |

## License

To be decided.
