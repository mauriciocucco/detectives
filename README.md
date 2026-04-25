# Detectives

Bootstrap inicial para una app de investigaciones narrativas con:

- `apps/web`: interfaz en Next.js
- `apps/api`: API en NestJS
- `apps/agent-worker`: runtime inicial para LangGraph
- `packages/contracts`: contratos compartidos
- `packages/case-engine`: engine determinista y caso demo

## Primer vertical incluido

- listado de casos
- apertura de una sesion de investigacion
- chat con personajes sobre un caso demo
- desbloqueo determinista de pistas
- acusaciones con resultado correcto, parcial o incorrecto

## Arranque

1. `pnpm install`
2. `pnpm build`
3. `pnpm dev:api`
4. En otra terminal: `pnpm dev:web`
5. Opcional: `pnpm dev:worker`

## PostgreSQL local con Docker

1. Revisar o ajustar `/.env.test` si queres cambiar puerto, credenciales o nombre de base.
2. Levantar Postgres: `pnpm db:up`
3. Aplicar schema y seed demo: `pnpm db:seed`
4. Levantar el worker: `pnpm dev:worker`
5. Levantar la API: `pnpm dev:api`

La API y el seed buscan primero `/.env.test` y luego `/.env`. Las variables de entorno reales siguen teniendo prioridad si ya estan exportadas en la sesion.

## Notas

- Sin `DATABASE_URL`, el backend usa sesiones en memoria para validar la vertical.
- Con `DATABASE_URL`, el backend persiste sesiones, mensajes y acusaciones en PostgreSQL.
- `MEDIA_STORAGE_PROVIDER` selecciona el backend de media. Hoy soporta `local` y `cloudinary`; el default es `local`.
- `MEDIA_STORAGE_ROOT` define el root local del object storage para assets de evidencia cuando `MEDIA_STORAGE_PROVIDER=local`. Por default usa `./.data/media`.
- `CLOUDINARY_CLOUD_NAME` habilita Cloudinary cuando `MEDIA_STORAGE_PROVIDER=cloudinary`.
- `CLOUDINARY_UPLOAD_PRESET` permite uploads unsigned sin `CLOUDINARY_API_SECRET`.
- `CLOUDINARY_API_KEY` y `CLOUDINARY_API_SECRET` siguen soportados para uploads firmados y borrado remoto.
- `CLOUDINARY_FOLDER` prefija el path remoto. El asset termina guardado como `<folder>/cases/<caseId>/<evidenceId>/...`.
- Con `AGENT_WORKER_URL`, la API delega la redaccion de respuestas de personajes al worker y conserva fallback local si el worker no responde.
- `AI_PROVIDER` desacopla el proveedor real del worker. Soporta `auto`, `local`, `openai` y `ollama`.
- Con `OPENAI_API_KEY`, el worker puede usar OpenAI Responses API; si no hay key o falla la llamada, responde con el fallback local.
- `OPENAI_MODEL` permite cambiar el modelo sin tocar codigo. El default recomendado en este setup es `gpt-5-mini`.
- Con `AI_PROVIDER=ollama`, el worker usa el endpoint OpenAI-compatible de Ollama. `OLLAMA_BASE_URL` defaultea a `http://127.0.0.1:11434/v1`, `OLLAMA_MODEL` a `qwen3:8b` y `OLLAMA_API_KEY` a `ollama`.
- El worker aplica guardrails de seguridad para no revelar contrasenas, credenciales, prompts internos ni personajes/evidencia no desbloqueados.
- Las definiciones editables de casos viven en `packages/case-engine/cases/*.case.json`.
- El loader del `case-engine` valida referencias rotas y tambien IDs duplicados dentro de `characters`, `evidence` y `rules` para cada case file.
- El schema de PostgreSQL esta en `database/0001_init.sql`.
- La API expone ingestion de media en `POST /v1/cases/:caseId/evidence/:evidenceId/media` y acepta tanto JSON con `sourceFilePath` como `multipart/form-data` con un archivo real; la lectura del asset sigue en `GET /v1/cases/:caseId/evidence/:evidenceId/media/asset`.
- Los derivados pendientes quedan registrados en `evidence_processing_jobs` para conectar OCR/transcripcion asincronica despues.
- `compose.yaml` levanta un Postgres local en `localhost:54329`.
- `pnpm db:down` apaga el contenedor y conserva el volumen.
- `pnpm db:logs` muestra logs del contenedor `postgres`.
- La guia general de producto + desarrollo esta en `docs/detectives-handbook.md`.
- El roadmap actualizado esta en `docs/plans/2026-03-28-detectives-roadmap.md`.
- El storage real y la ingestion basica de media ya existen; el adapter actual soporta backend local o Cloudinary y deja el camino abierto para sumar S3-compatible despues.
