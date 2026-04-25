# Detectives Handbook

Documento de referencia para entender el proyecto desde dos miradas:

- producto: que puede hacer hoy el juego y cual es la experiencia esperada
- desarrollo: como esta armado, donde vive cada responsabilidad y como extenderlo

No es un roadmap ni un corte historico. Es una foto operativa del sistema actual.

## 1. Que es Detectives

Detectives es una app/juego de investigacion narrativa.

La idea central es esta:

- el jugador abre un caso
- conversa con personajes
- desbloquea pistas de manera determinista
- revisa evidencia
- arma una teoria
- acusa a un sospechoso
- obtiene un resultado correcto, parcial o incorrecto

El sistema esta armado para que el modelo aporte tono, redaccion y contexto conversacional, pero no controle la verdad del caso.

Esa separacion es la regla mas importante del proyecto:

- el canon vive en el `case-engine`
- LangGraph orquesta el runtime de la partida
- el worker redacta respuestas dentro de limites

## 2. Que puede hacer hoy el juego

Hoy la vertical jugable ya existe.

### Experiencia del jugador

El jugador puede:

- ver casos disponibles
- abrir una sesion de investigacion
- retomar sesiones anteriores
- hablar con personajes desbloqueados
- desbloquear nuevos personajes y nueva evidencia
- revisar evidencia textual y archivos reales
- acusar a sospechosos visibles con una explicacion
- recibir outcomes `wrong`, `partial` o `correct`
- cerrar el caso cuando la acusacion correcta resuelve la investigacion

### Ejemplo real del caso demo

El caso demo actual es `la-noche-del-medano`.

Empieza con:

- 1 contacto principal visible: `Celeste Ibarra`
- 2 evidencias visibles: `pickup-camera-frame` y `last-phone-ping`
- una apertura narrativa desde el sistema y otra desde el companion interno

Luego el jugador puede, por ejemplo:

1. hablar con Celeste sobre `medanos`, `bosque`, `casilla` o `zona sur`
2. desbloquear nuevos personajes y la foto de la casilla
3. hablar con Malena sobre `llaves` o `recepcion` para desbloquear el log de llaves
4. hablar con Nadia sobre `audio` o `rescate` para desbloquear la transcripcion del audio
5. revisar evidencia y sospechosos visibles
6. acusar a Malena y obtener un resultado parcial
7. desbloquear a Nicolas y nueva evidencia
8. acusar a Nicolas y cerrar el caso

### Que no hace hoy el juego

Todavia no hace, al menos como feature publica:

- generacion libre de casos desde UI
- herramientas editoriales completas
- multi-step real de gameplay visible para el jugador
- replay publico de partidas alternas
- comparacion publica de ramas
- OCR o transcripcion automatica productiva
- voz STT/TTS productiva

## 3. Como esta armado el monorepo

### Apps principales

- `apps/web`: frontend en Next.js
- `apps/api`: API en NestJS
- `apps/agent-worker`: worker de respuestas de personajes

### Packages principales

- `packages/contracts`: tipos compartidos entre web, API, worker y engine
- `packages/case-engine`: motor determinista del caso

### Otras piezas

- `database/0001_init.sql`: schema inicial de PostgreSQL
- `docs/plans/*`: roadmap y cortes de progreso

## 4. Quien decide que en el sistema

Esta tabla resume la division real de responsabilidades.

| Capa | Decide | No decide |
| --- | --- | --- |
| `case-engine` | verdad del caso, unlocks, outcomes de acusacion, personajes y evidencia disponibles | tono final del texto, tooling de replay |
| `runtime graph` | fase, escena, journal, sugerencias, pausas, replay tecnico, auditoria | canon, unlocks reales, culpable |
| `agent-worker` | redaccion, foco conversacional, respuesta dentro de policy | desbloqueos, transiciones canonicas, verdad del caso |
| `web` | presentacion, navegacion, ejecucion de flujos del jugador | logica canonica del caso |

## 5. LangGraph explicado desde cero en este proyecto

Si venis empezando con LangGraph, lo mas importante aca es no pensar "LangGraph = todo el juego".

En Detectives LangGraph se usa en dos lugares diferentes:

### A. En el worker

El worker usa un grafo chico para preparar una respuesta:

- inspecciona el turno
- detecta modo de respuesta
- arma foco de evidencia y relaciones
- prepara un plan de respuesta
- compone la respuesta final

Eso vive en `apps/agent-worker/src/index.ts`.

Es un uso acotado: ayuda a estructurar una respuesta conversacional.

### B. En la API, como runtime de la partida

Este es el uso mas importante.

El archivo clave es `apps/api/src/modules/investigations/investigation-runtime.graph.ts`.

Aca LangGraph no solo redacta algo. Aca orquesta el estado vivo de la investigacion:

- en que fase esta la partida
- que escena esta activa
- si hay una pausa pendiente del jugador
- si se puede seguir con mensajes o acusaciones
- que checkpoints quedaron persistidos
- que se puede auditar despues

En otras palabras:

- antes: LangGraph era mas bien un helper de replies
- ahora: LangGraph es el motor del runtime de la sesion

### Conceptos de LangGraph que ya usamos

#### State

Es el estado que fluye por el grafo.

En nuestro caso contiene cosas como:

- sesion
- accion actual
- turno preparado
- reply
- runtime scene
- worker route
- interrupciones

#### Nodes

Son pasos concretos del flujo.

Ejemplos:

- sincronizar runtime
- preparar mensaje
- pedir reply al worker
- aplicar acusacion
- pausar por una decision del jugador

#### Edges y routing

Permiten decidir a que paso ir despues segun el estado.

Ejemplo:

- si la accion es `message`, ir al subflow de mensaje
- si es `accusation`, ir al subflow de acusacion
- si hay `player_choice`, routear al subgraph correcto

#### Interrupt

Es una pausa real del grafo.

La usamos cuando el juego necesita que el jugador tome una decision antes de seguir.

Hoy existen dos interrupciones reales:

- `player_choice`
- `accusation_review`

#### Checkpoints

Son snapshots persistidos del thread del runtime.

Sirven para:

- reanudar
- auditar
- comparar
- hacer forks internos
- navegar replay tecnico

## 6. Flujo real de una partida

### Flujo principal

1. el jugador crea o reabre una investigacion
2. la API sincroniza la sesion con el `case-engine`
3. el runtime graph calcula fase y escena
4. el jugador manda un mensaje o acusa
5. el `case-engine` prepara el turno y valida unlocks canonicos
6. el runtime graph decide como sigue la escena
7. si corresponde, la API llama al worker para redactar
8. la sesion se persiste
9. el frontend muestra nuevo estado, notas, choices y evidencia

### Fases actuales del runtime

Las fases operativas actuales son:

- `briefing`
- `fieldwork`
- `interrogation`
- `analysis`
- `accusation`
- `resolution`

### Ejemplo simple de transicion

Si el jugador habla con un personaje desbloqueado:

- el runtime entra en `interrogation`
- se fija el `activeCharacterId`
- se prepara la escena
- se scopea el contexto
- se decide si se llama al worker
- se persiste el resultado

Si el jugador acusa y la acusacion es parcial:

- el `case-engine` aplica el outcome parcial
- puede desbloquear nuevo sospechoso o nueva evidencia
- el runtime pasa a `analysis`
- el caso sigue abierto

Si la acusacion es correcta:

- el estado pasa a `resolution`
- ya no se permiten nuevos mensajes ni nuevas acusaciones

## 7. Que es scene-aware en este proyecto

Una parte importante del trabajo reciente fue volver scene-aware al runtime.

Eso quiere decir que el sistema ya no trata todos los mensajes igual.

Cada escena tiene:

- `kind`
- `label`
- `objective`
- `tone`
- `focusCharacterIds`
- `focusEvidenceIds`

Ejemplo:

- `briefing` ordena hipotesis iniciales
- `interrogation` presiona contradicciones de un personaje puntual
- `analysis` cruza sospechosos y evidencia visible
- `accusation` tensiona una teoria sin resolver el canon por fuera del engine

Antes del worker ya existe una capa determinista que:

- prepara semantica de escena
- recorta contexto
- define policy
- decide si llamar o no al worker

## 8. Que significa que el sistema sea determinista

En Detectives "determinista" significa que lo importante del caso no depende de que el modelo improvise.

### Ejemplos de comportamiento determinista

- si una regla dice que hablar con Malena sobre `llaves` desbloquea `cabin-master-key-log`, eso siempre pasa
- si acusas al sospechoso correcto, el outcome correcto esta definido en el JSON del caso
- si acusas a Malena en el caso demo, el resultado parcial esta definido de antemano

### Ejemplos de comportamiento no determinista

- como suena la respuesta del personaje
- que frase usa para empujar una contradiccion
- como se redacta el mismo contenido con distinto tono

## 9. Que hace el worker y que pasa si falla

El worker recibe un `CharacterReplyRequest`.

Ese request ya llega con:

- contexto del caso
- personaje
- runtimeContext
- dialoguePolicy
- relaciones visibles
- evidencia visible
- mensajes recientes
- flags y notas
- fallbackResponse

El worker puede usar:

- proveedor local
- OpenAI
- Ollama

Si falla:

- la API conserva fallback local
- la investigacion no se rompe
- queda trazabilidad del motivo (`worker_timeout`, `provider_error`, etc.)

Esto es importante para producto:

- la app puede seguir funcionando aunque el proveedor AI falle

Y para desarrollo:

- los tests cubren varios caminos de fallback

## 10. Auditoria interna y Runtime Lab

El proyecto ya tiene una superficie interna fuerte de auditoria.

### Que es el Runtime Lab

Es una ruta interna por sesion:

- `/runtime/:sessionId`

Sirve para inspeccionar:

- runtime actual
- checkpoints
- snapshots historicos
- comparaciones
- forks internos
- replay guiado
- telemetria de uso de worker
- decision recomendada de estrategia de worker
- lectura cruzada entre sesiones del mismo caso

### Que problema resuelve

Permite entender:

- por que una sesion termino en cierta escena
- donde quedo una pausa pendiente
- si hubo drift entre runtime y sesion
- si una escena usa worker o lo saltea
- si hay evidencia real para explorar multi-step o no

### Importante

Todo esto hoy es tooling interno.

No forma parte de la experiencia del jugador final.

## 11. Que es single-step, multi-step e "interrupcion"

### Single-step

La escena resuelve su paso conversacional con una sola llamada efectiva al worker.

Ejemplo:

1. el sistema prepara contexto
2. el worker redacta
3. se persiste el resultado

### Multi-step

Seria una escena con mas de un paso real antes de cerrar el turno.

Ejemplo hipotetico de interrogatorio:

1. clasificar la intencion del turno
2. decidir disclosure permitido
3. redactar la respuesta final

Eso todavia no esta abierto como flow real de gameplay. Por ahora se mide si hace falta.

### Interrupcion

Es cuando el runtime para y espera una accion del jugador.

Hoy ya existen:

- `player_choice`
- `accusation_review`

Ejemplo de `player_choice`:

- el runtime sugiere "hablar con X", "revisar evidencia", "preparar acusacion"
- la partida se pausa
- el jugador elige
- el grafo reanuda desde ahi

## 12. Que es una lectura cruzada por caso

Esto se agrego para no decidir cosas mirando una sola sesion aislada.

La idea es:

- una sesion puntual puede tener poca muestra
- pero varias sesiones del mismo caso pueden mostrar un patron estable

Ejemplo:

- sesion 1: interrogatorio parece corto
- sesion 2: interrogatorio funciona bien
- sesion 3: interrogatorio funciona bien
- sesion 4: interrogatorio funciona bien

Conclusion:

- no hace falta agregar complejidad solo porque una corrida aislada dejo dudas

Eso hoy ya se puede ver en el Runtime Lab con `includeCaseTelemetry=true`.

## 13. Que endpoints importantes existen

### Casos e investigaciones

- `GET /v1/cases`
- `POST /v1/investigations`
- `GET /v1/investigations`
- `GET /v1/investigations/:sessionId`
- `POST /v1/investigations/:sessionId/messages`
- `POST /v1/investigations/:sessionId/accusations`

### Interrupciones y runtime

- `POST /v1/investigations/:sessionId/interrupts/player-choice`
- `POST /v1/investigations/:sessionId/interrupts/player-choice/resume`
- `POST /v1/investigations/:sessionId/interrupts/accusation-review`
- `POST /v1/investigations/:sessionId/interrupts/accusation-review/resume`
- `GET /v1/investigations/:sessionId/runtime`
- `POST /v1/investigations/:sessionId/runtime/forks`
- `POST /v1/investigations/:sessionId/runtime/forks/prune`

### Media

- `POST /v1/cases/:caseId/evidence/:evidenceId/media`
- `GET /v1/cases/:caseId/evidence/:evidenceId/media/asset`
- `GET /v1/cases/:caseId/evidence/:evidenceId/media/derivatives/:derivativeKind`

## 14. Como se crea un caso nuevo

Hoy los casos se crean editando archivos JSON en:

- `packages/case-engine/cases/*.case.json`

### Estructura minima que un caso necesita

Un caso define, al menos:

- `summary`
- `characters`
- `evidence`
- `initialCharacterIds`
- `initialEvidenceIds`
- `culpritId`
- `accompliceId`
- `suspectIds`
- `rules`
- `defaultResponses`
- `promptProfile`
- `accusationOutcomes`
- `initialNotes`
- `openingMessage`

Tambien puede definir:

- `companionOpeningMessage`
- `localReplyAddenda`
- `offTopicRedirects`
- `characterRelationships`
- `characterDialoguePolicies`

### Regla mental para escribir un caso

Pensalo en este orden:

1. cual es la verdad canonica
2. quienes son culpable y complice
3. que sospechosos visibles existen
4. que piezas de evidencia existen
5. con que personajes y evidencia arranca el jugador
6. que preguntas o palabras desbloquean cada cosa
7. que outcomes de acusacion existen

### Como funcionan los unlocks

Los unlocks viven en `rules`.

Cada regla dice:

- para que personaje aplica
- que keywords activan la regla
- que personajes desbloquea
- que evidencias desbloquea
- que `systemEvent` deja
- que `response` dispara

Ejemplo:

- si el jugador le pregunta a Malena por `llaves` o `recepcion`
- se desbloquea `cabin-master-key-log`

### Como funcionan las acusaciones

Las acusaciones viven en `accusationOutcomes`.

Hay:

- un outcome `default`
- outcomes especificos por `suspectId`

Cada outcome define:

- `verdict`
- `status`
- `summary`
- `note`
- unlocks extra

### Validaciones del loader

El loader valida bastante.

Por ejemplo:

- ids duplicados
- referencias rotas
- sospechosos inexistentes
- unlocks a personajes o evidencia inexistentes
- relaciones entre personajes invalidas
- dialogue policies sobre personajes inexistentes

Eso vive en `packages/case-engine/src/case-loader.ts`.

## 15. Como sumar media a un caso

La evidencia puede tener media asociada.

Hoy existen dos caminos:

- definir media catalogada
- ingerir media real por API

### Providers actuales

- `local`
- `cloudinary`

### Que queda preparado

El sistema ya deja listos:

- asset principal
- derivados
- jobs pendientes

Eso prepara el camino para OCR o transcripcion posterior.

## 16. Como correr el proyecto

### Modo simple

1. `pnpm install`
2. `pnpm build`
3. `pnpm dev:api`
4. `pnpm dev:web`
5. opcional: `pnpm dev:worker`

### Con PostgreSQL local

1. `pnpm db:up`
2. `pnpm db:seed`
3. `pnpm dev:worker`
4. `pnpm dev:api`
5. `pnpm dev:web`

## 17. Tests importantes

Los comandos principales hoy son:

- `pnpm test:api:memory`
- `pnpm test:api:postgres`
- `pnpm test:case-engine`
- `pnpm test:worker`
- `pnpm test:web`

### Que cubren de forma general

- flujo principal de investigacion
- persistencia en memoria y PostgreSQL
- desbloqueos
- acusaciones
- interrupciones
- runtime audit
- replay y forks internos
- telemetria de worker
- media ingestion
- fallback del worker

## 18. Preguntas esenciales

### Donde vive la verdad del caso

En el `case-engine` y en el archivo del caso.

### El LLM puede inventar la solucion

No deberia.

Puede redactar, orientar, presionar o deflectar, pero no definir canon.

### Si el worker falla, la partida se rompe

No.

La API cae a fallback local.

### Hoy LangGraph controla todo el juego

No.

Controla el runtime de la sesion y parte del pipeline conversacional, pero no el canon.

### Se pueden retomar sesiones

Si.

En memoria durante la corrida local y en PostgreSQL de forma persistente.

### Se pueden crear ramas alternativas del juego para jugadores

No como feature publica.

Hoy los forks y replay son internos.

### Ya existe multi-step real

No como decision de producto abierta al jugador.

Hoy existe medicion y preparacion de terreno.

### Se pueden cargar archivos reales

Si.

Ya existe ingestion basica de media.

## 19. Mapa rapido de archivos clave

### Producto y arquitectura

- `README.md`
- `docs/plans/2026-03-28-detectives-roadmap.md`
- `docs/plans/2026-03-29-langgraph-runtime-progress.md`

### Caso y engine

- `packages/case-engine/cases/la-noche-del-medano.case.json`
- `packages/case-engine/src/index.ts`
- `packages/case-engine/src/case-loader.ts`

### Runtime principal

- `apps/api/src/modules/investigations/investigation-runtime.graph.ts`
- `apps/api/src/modules/investigations/investigations.service.ts`
- `apps/api/src/modules/investigations/investigations.controller.ts`

### Worker

- `apps/agent-worker/src/index.ts`
- `apps/agent-worker/src/reply/*`

### Web

- `apps/web/src/components/case-desk.tsx`
- `apps/web/src/components/runtime-audit-workbench.tsx`
- `apps/web/src/app/runtime/[sessionId]/page.tsx`

## 20. En una frase: que tenemos hoy

Tenemos una vertical jugable donde:

- el caso es determinista
- la experiencia conversacional es flexible
- LangGraph ya orquesta el runtime de la partida
- el sistema es auditable
- las sesiones se pueden persistir y reanudar
- ya existe tooling serio para entender que hizo el runtime y por que

## 21. Que conviene leer despues de este documento

Si venis por producto:

1. `packages/case-engine/cases/la-noche-del-medano.case.json`
2. `docs/plans/2026-03-28-detectives-roadmap.md`
3. `apps/web/src/components/case-desk.tsx`

Si venis por backend/runtime:

1. `packages/contracts/src/index.ts`
2. `packages/case-engine/src/index.ts`
3. `apps/api/src/modules/investigations/investigation-runtime.graph.ts`
4. `apps/api/test/support/investigation-flow-fixture.mjs`

Si venis por LangGraph:

1. `apps/agent-worker/src/index.ts`
2. `apps/api/src/modules/investigations/investigation-runtime.graph.ts`
3. `docs/plans/2026-03-29-langgraph-runtime-progress.md`
