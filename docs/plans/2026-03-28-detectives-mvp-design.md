# Detectives MVP Design

## Objetivo

Construir una vertical inicial para un juego/app de investigacion donde el jugador:

- conversa libremente con personajes
- desbloquea pistas
- consulta evidencia desde una interfaz interna
- acusa sospechosos y obtiene resultados parciales o definitivos

## Principios

- La verdad del caso vive en el backend, no en el LLM.
- Los agentes interpretan personajes dentro de limites definidos por el caso.
- El desbloqueo de pistas es determinista y auditable.
- La primera iteracion debe ser un modular monolith con un worker separado para agentes.

## Bounded Contexts

- `cases`: catalogo, definiciones y assets del caso
- `investigations`: progreso del jugador, mensajes, acusaciones y flags
- `evidence`: metadata, storage y derivados
- `characters`: perfiles, restricciones y conocimiento
- `agent-runtime`: orquestacion conversacional y adapters de LLM/STT/TTS

## Vertical Slice

El bootstrap incluye un caso demo llamado `midnight-ledger` con:

- 4 personajes
- 4 piezas de evidencia
- 3 reglas de desbloqueo
- 1 flujo de acusacion parcial

## Estado Actual

La base del MVP ya cubre:

- frontend jugable para abrir una investigacion, conversar y acusar
- engine determinista para reglas, desbloqueos y resolucion de acusaciones
- persistencia opcional en PostgreSQL para sesiones, mensajes y acusaciones
- worker separado para respuestas de personajes con fallback local y guardrails

## Ajustes de Roadmap

La persistencia real en PostgreSQL deja de ser un pendiente del roadmap inmediato porque ya existe en la API y en el schema actual.

Tambien conviene bajar prioridad a voz y embeddings hasta que exista una necesidad clara de media real, busqueda o procesamiento asincronico. Hoy el mayor cuello de botella no es inteligencia adicional sino producto, UX y operacion.

## Proxima Iteracion

- mejorar la UX de investigacion: seleccion de sospechosos, evidencia mas navegable, estados de sesion y continuidad de partida
- endurecer la integracion API <-> worker: observabilidad, timeouts, retries, trazabilidad y contratos de error
- ampliar el runtime conversacional sin delegar la verdad del caso al modelo
- preparar ingestion de media real con object storage como base para OCR y transcripcion posteriores

## Fuera de Alcance Inmediato

- voz y TTS/STT productivos
- embeddings como feature primaria
- flujos de analisis abiertos que rompan el control determinista del caso
