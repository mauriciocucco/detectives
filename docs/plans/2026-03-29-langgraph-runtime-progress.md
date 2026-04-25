# LangGraph Runtime Progress

## Objetivo

Dejar de usar LangGraph solo para la generacion de replies del worker y empezar a usarlo como motor de ejecucion de la partida, sin romper dos principios:

- la verdad del caso sigue en el `case-engine`
- LangGraph orquesta estado de runtime, no canon ni desbloqueos

## Lo Hecho

### 1. Runtime persistido dentro de la sesion

Se agrego un `runtime` tipado a `InvestigationSession` con:

- `threadId`
- `phase`
- `turn`
- `currentSceneId`
- `activeCharacterId`
- `lastSceneSummary`
- `journal`
- `pendingChoices`
- `trustByCharacter`
- `suspicionByCharacter`

Esto quedo modelado en `packages/contracts/src/index.ts`.

### 2. Estado inicial de runtime en el engine

El `case-engine` ahora genera un estado inicial de runtime al arrancar una investigacion:

- fase inicial `briefing`
- escena inicial `scene-briefing`
- turno `0`
- journal inicial basado en notas del caso

Esto quedo centralizado en `createInitialRuntimeState()` dentro de `packages/case-engine/src/index.ts`.

### 3. Persistencia real en PostgreSQL

Se agrego `runtime_state JSONB` a `investigation_sessions` en `database/0001_init.sql`.

La API ya:

- guarda `runtime_state` al crear o actualizar sesiones
- reconstruye `runtime` al leer sesiones
- tolera sesiones previas sin runtime explicito

Esto se implemento en `apps/api/src/modules/investigations/investigations.repository.ts`.

### 4. Grafo principal de investigacion en la API

Se creo `apps/api/src/modules/investigations/investigation-runtime.graph.ts`.

Ese grafo hoy resuelve tres acciones:

- `synchronize`
- `message`
- `accusation`

El flujo actual hace:

- sincronizacion de runtime
- ruteo por accion
- preparacion de turno de mensaje
- pedido de reply al worker cuando corresponde
- aplicacion del mensaje o acusacion
- actualizacion final del runtime

LangGraph ahora decide:

- fase activa
- escena activa
- resumen corto de escena
- journal reciente
- sugerencias de proximos pasos
- metricas sociales simples

LangGraph no decide:

- reglas de unlock
- verdad del caso
- culpable real
- resolucion de acusaciones fuera de outcomes canonicos

### 5. InvestigationsService ya pasa por el runtime graph

`apps/api/src/modules/investigations/investigations.service.ts` ya no arma el flujo de mensajes y acusaciones como una secuencia suelta.

Ahora:

- `createInvestigation()` sincroniza runtime desde el inicio
- `sendMessage()` pasa por el grafo principal
- `submitAccusation()` pasa por el grafo principal
- `getInvestigation()` y reanudacion conservan runtime persistido

### 6. Visibilidad en UI

La web actual muestra parte del runtime sin cambiar la API publica:

- fase actual
- escena activa
- turno
- journal de escena
- `pendingChoices`

Esto quedo en `apps/web/src/components/case-desk.tsx`.

### 7. Pruebas y validacion

Se actualizaron las regresiones para verificar runtime en el flujo principal.

Quedo validado con:

- `pnpm test:api:memory`
- `pnpm test:worker`
- `pnpm test:case-engine`
- `pnpm test:web`

Observacion:

- `pnpm --filter @detectives/web build` no quedo validado porque falla la descarga de Google Fonts en el entorno actual. No aparece un error funcional del runtime nuevo en esa build.

### 8. Contexto de escena integrado al worker

`CharacterReplyRequest` ahora lleva `runtimeContext` con:

- `phase`
- `turn`
- `currentSceneId`
- `scene`
- `activeCharacterId`
- `lastSceneSummary`

La escena ya no se arma solo como un string suelto para el worker. Ahora se resuelve desde una definicion explicita con:

- `kind`
- `label`
- `objective`
- `tone`
- `focusCharacterIds`
- `focusEvidenceIds`

Eso ya se usa en:

- `packages/case-engine/src/index.ts` para preparar el turno con preview de escena
- `apps/api/src/modules/investigations/investigation-runtime.graph.ts` para derivar el runtime final
- `apps/agent-worker/src/index.ts` y `apps/agent-worker/src/reply/openai-provider.ts` para plan y prompt
- `apps/agent-worker/src/reply/local-reply.ts` para orientar mejor el fallback local

### 9. Checkpointer persistente real en PostgreSQL

El runtime graph principal ya no depende de `MemorySaver` cuando la API corre con base de datos.

Ahora:

- en modo memoria sigue usando `MemorySaver`
- en modo PostgreSQL usa `InvestigationRuntimePostgresSaver`
- los checkpoints quedan ligados a `thread_id = session.id`
- los writes intermedios tambien se persisten

Eso quedo implementado en:

- `apps/api/src/modules/investigations/investigation-runtime.checkpointer.ts`
- `apps/api/src/modules/investigations/investigation-runtime.graph.ts`
- `database/0001_init.sql`

Tablas nuevas:

- `investigation_runtime_checkpoints`
- `investigation_runtime_checkpoint_writes`

Con esto ya queda cubierta la base tecnica para:

- replay real por thread
- historial de checkpoints
- inspeccion posterior del flujo ejecutado

### 10. Primera interrupcion real de jugador sobre `pendingChoices`

`pendingChoices` dejo de ser solo una sugerencia renderizada.

Ahora existe un flujo real de pausa y reanudacion del runtime graph:

- `POST /v1/investigations/:sessionId/interrupts/player-choice` pausa el thread activo
- la pausa queda persistida en LangGraph por `thread_id = session.id`
- el `runtime_state` guarda `pendingInterrupt`
- mientras esa interrupcion esta pendiente no se pueden mandar mensajes ni acusaciones
- `POST /v1/investigations/:sessionId/interrupts/player-choice/resume` reanuda el thread con `choiceId`

En este primer corte, la decision del jugador ya mueve el runtime a un subflujo operativo concreto:

- `contact_character` abre escena de interrogatorio para ese personaje
- `review_evidence` fuerza escena de analisis
- `submit_accusation` prepara escena de acusacion

Tambien quedo conectado en la UI actual para que las sugerencias se puedan ejecutar con un click.

### 11. Transiciones de escenas endurecidas

La resolucion de escenas dejo de estar repartida entre heuristicas del engine y mutaciones manuales del runtime graph.

Ahora existe una capa central para resolver y validar la escena activa:

- `packages/case-engine/src/index.ts` resuelve transiciones canonicas por accion
- `synchronize` conserva escenas validas en vez de recalcularlas de forma ambigua
- `activeCharacterId` ya no sobrevive fuera de interrogatorio por accidente
- `resolution` pasa a comportarse como estado terminal para mensajes, acusaciones e interrupciones nuevas

Con esto se cerro un drift concreto:

- despues de una acusacion parcial la sesion quedaba en `analysis`
- al rehidratar y sincronizar podia volver sola a `interrogation` si arrastraba `activeCharacterId`

Eso ya no ocurre ni en memoria ni en PostgreSQL.

### 12. Endpoint de auditoria del runtime y checkpoints

La API ahora expone un corte de inspeccion directa para el thread de runtime:

- `GET /v1/investigations/:sessionId/runtime`

El endpoint devuelve:

- `runtime` actual ya sincronizado
- backend de checkpointer activo (`memory` o `postgres`)
- cantidad de checkpoints del thread
- ultimo `checkpointId`
- lista de checkpoints con `metadata`, `channel_values`, `channel_versions` y `pendingWrites`

La implementacion reutiliza el `BaseCheckpointSaver` del runtime graph en vez de leer tablas PostgreSQL de forma ad hoc, asi que la misma forma de respuesta funciona igual en memoria y en base real.

Eso quedo implementado en:

- `packages/contracts/src/index.ts`
- `apps/api/src/modules/investigations/investigation-runtime.graph.ts`
- `apps/api/src/modules/investigations/investigations.service.ts`
- `apps/api/src/modules/investigations/investigations.controller.ts`

Quedo validado con:

- `pnpm test:api:memory`
- `pnpm test:api:postgres`

### 13. Vista interna de debugging sobre runtime audit

La web ahora puede inspeccionar el thread de runtime sin cambiar el flujo principal del jugador.

Se agrego un panel interno de `Runtime debug` sobre la mesa de investigacion que carga bajo demanda:

- runtime actual sincronizado
- fase, escena, turno y foco activo
- journal del runtime
- decisiones visibles y pausa pendiente
- metricas de `trust` y `suspicion`
- lista de checkpoints con `metadata`, `channelValues`, `channelVersions`, `versionsSeen` y `pendingWrites`

La vista reutiliza el endpoint ya existente:

- `GET /v1/investigations/:sessionId/runtime`

Eso quedo implementado en:

- `apps/web/src/lib/api.ts`
- `apps/web/src/components/case-desk.tsx`
- `apps/web/src/app/globals.css`

Quedo validado con:

- `pnpm test:web`
- `pnpm --filter @detectives/web typecheck`

### 14. Fork y time-travel internos sobre checkpoints persistidos

Se tomo la decision de dejar fork y time-travel como tooling interno por ahora, sin volverlo todavia una operacion publica de gameplay.

La API ahora soporta dos cosas nuevas para auditoria tecnica del runtime:

- seleccionar un `checkpointId` puntual al inspeccionar el thread
- crear forks internos copiando la cadena de checkpoints a otro `checkpoint_ns`

El audit endpoint acepta ahora:

- `checkpointNs`
- `checkpointId`
- `beforeCheckpointId`
- `limit`

Y devuelve, cuando corresponde:

- `selectedSnapshot` con `values`, `next`, `tasks`, `session` y `runtime`
- info del namespace auditado
- ventana paginable de checkpoints

Tambien existe un nuevo corte interno:

- `POST /v1/investigations/:sessionId/runtime/forks`

Ese fork:

- no crea una nueva sesion canonica
- no cambia el `runtime_state` persistido de la partida real
- copia los checkpoints del hilo fuente a un `checkpoint_ns` nuevo
- funciona igual en `memory` y en `postgres`

Eso quedo implementado en:

- `packages/contracts/src/index.ts`
- `apps/api/src/modules/investigations/investigation-runtime.graph.ts`
- `apps/api/src/modules/investigations/investigations.service.ts`
- `apps/api/src/modules/investigations/investigations.controller.ts`
- `apps/api/src/modules/investigations/dto/get-runtime-audit.dto.ts`
- `apps/api/src/modules/investigations/dto/create-runtime-fork.dto.ts`

Quedo validado con:

- `pnpm test:api:memory`
- `pnpm test:api:postgres`
- `pnpm --filter @detectives/web typecheck`

### 15. Primer corte real de subgraphs por tipo de `player_choice`

La primera interrupcion de jugador dejo de resolverse como un solo nodo que mutaba runtime y salia.

Ahora la reanudacion de `player_choice` pasa por un routing explicito y por subgraphs separados para:

- `contact_character`
- `review_evidence`
- `submit_accusation`

Cada subgraph:

- valida la eleccion seleccionada antes de aplicar runtime
- prepara el runtime de la escena correspondiente con su semantica propia
- deja trazas internas auditables en checkpoints con `playerChoiceRoute` y `playerChoiceStage`

Con esto el flujo deja de ser solo "resume -> cambio de escena" y pasa a tener una estructura que ya permite crecer por tipo de decision sin mezclar toda la logica en el grafo principal.

Eso quedo implementado en:

- `apps/api/src/modules/investigations/investigation-runtime.graph.ts`
- `apps/api/test/support/investigation-flow-fixture.mjs`
- `apps/api/test/investigation-flow.test.mjs`

Quedo validado con:

- `pnpm test:api:memory`
- `pnpm test:api:postgres`

### 16. Replay/debug interno navegable sobre forks y checkpoints

La auditoria interna dejo de ser solo una lista fija de checkpoints.

Ahora el tooling interno permite:

- filtrar checkpoints por `source` y `step`
- seleccionar un `checkpointId` puntual para inspeccionar su snapshot
- crear forks internos desde el ultimo checkpoint visible o desde uno puntual
- cambiar el `checkpoint_ns` activo desde la UI interna para navegar root y forks creados

La vista interna de `Runtime debug` sigue embebida en la mesa principal, pero ya permite una navegacion tecnica real sobre el historial del thread:

- namespace activo
- snapshot actual vs snapshot historico seleccionado
- filtros rapidos sobre la ventana de checkpoints
- creacion de fork y salto inmediato al namespace nuevo

Eso quedo implementado en:

- `apps/api/src/modules/investigations/dto/get-runtime-audit.dto.ts`
- `apps/api/src/modules/investigations/investigation-runtime.graph.ts`
- `apps/api/src/modules/investigations/investigations.service.ts`
- `apps/api/test/support/investigation-flow-fixture.mjs`
- `apps/web/src/lib/api.ts`
- `apps/web/src/components/case-desk.tsx`
- `apps/web/src/app/globals.css`
- `apps/web/test/api-client.test.mjs`

Quedo validado con:

- `pnpm test:api:memory`
- `pnpm test:api:postgres`
- `pnpm test:web`
- `pnpm --filter @detectives/web typecheck`
- `pnpm --filter @detectives/web typecheck`

### 17. Cobertura de historial y forks endurecida

El corte siguiente dejo de validar solo que existan checkpoints y forks.

Ahora las regresiones de API verifican tambien invariantes mas finos del historial:

- cadena `parentCheckpointId -> checkpointId` completa dentro del namespace auditado
- continuidad de ventanas historicas usando `beforeCheckpointId`
- seleccion de un checkpoint historico real, no solo el ultimo visible
- equivalencia estructural entre el lineage fuente y el fork copiado a otro `checkpoint_ns`
- aislamiento del namespace root despues de crear un fork interno

Con esto queda mejor cerrada la base antes de agregar comparacion entre snapshots o replay guiado:

- si se rompe la parent chain, la regresion lo detecta
- si un fork deja de copiar exactamente el lineage esperado, la regresion lo detecta
- si crear un fork contamina el namespace root, la regresion lo detecta

Eso quedo endurecido en:

- `apps/api/test/support/investigation-flow-fixture.mjs`

Quedo validado con:

- `pnpm test:api:memory`
- `pnpm test:api:postgres`

### 18. Comparacion interna entre checkpoints y namespaces

La auditoria interna ya no depende solo de inspeccionar snapshots aislados.

Ahora el endpoint de runtime puede comparar un checkpoint seleccionado contra otro corte de referencia:

- otro `checkpointId` del mismo namespace
- el ultimo checkpoint del namespace actual
- el ultimo checkpoint de otro `checkpoint_ns`, incluyendo forks internos

La respuesta agrega un diff operativo con:

- cambios escalares sobre `runtime`, `session`, `metadata`, `tasks` y señales de estado del snapshot
- cambios de colecciones sobre `journal`, `pendingChoices`, `pendingInterrupt.choices`, `unlocked*`, `flags`, `notes`, `next` y nombres de tasks
- resumen con `turnDelta`, `messageDelta` y cantidad de cambios detectados

La vista interna de `Runtime debug` ahora puede:

- elegir un checkpoint historico
- comparar ese corte contra el head del namespace actual o de otro namespace conocido
- confirmar rapido si un fork sigue alineado con el corte fuente o si ya diverge

Eso quedo implementado en:

- `packages/contracts/src/index.ts`
- `apps/api/src/modules/investigations/dto/get-runtime-audit.dto.ts`
- `apps/api/src/modules/investigations/investigations.service.ts`
- `apps/api/src/modules/investigations/investigation-runtime.graph.ts`
- `apps/api/test/support/investigation-flow-fixture.mjs`
- `apps/api/test/investigation-flow.test.mjs`
- `apps/web/src/lib/api.ts`
- `apps/web/src/components/case-desk.tsx`
- `apps/web/test/api-client.test.mjs`

Quedo validado con:

- `pnpm test:api:memory`
- `pnpm test:api:postgres`
- `pnpm test:web`
- `pnpm --filter @detectives/web typecheck`

### 19. Replay guiado sobre forks internos

El tooling interno ya no obliga a navegar un fork como una lista manual de checkpoints.

Ahora el endpoint de runtime expone, cuando el namespace auditado es un fork interno, estado explicito de replay con:

- `checkpointIds` ordenados de origen a head
- `startCheckpointId`
- `latestCheckpointId`
- `currentCheckpointId`
- `currentIndex`
- `previousCheckpointId`
- `nextCheckpointId`

Eso permite que la web trate el fork como una linea cronologica aislada y no solo como un namespace mas.

La vista interna de `Runtime debug` ahora agrega un bloque de replay guiado que permite:

- saltar al inicio del fork
- avanzar y retroceder paso a paso
- ir directo al final del lineage
- comparar automaticamente cada paso contra el checkpoint previo del mismo fork

Con esto el fork interno pasa a servir como superficie real de replay tecnico:

- no toca el `runtime_state` canonico de la partida
- no necesita exponer una operacion publica nueva de gameplay
- deja inspeccionar drift, transiciones y pausas del runtime como secuencia

Eso quedo implementado en:

- `packages/contracts/src/index.ts`
- `apps/api/src/modules/investigations/investigation-runtime.graph.ts`
- `apps/api/test/support/investigation-flow-fixture.mjs`
- `apps/api/test/investigation-flow.test.mjs`
- `apps/web/src/components/case-desk.tsx`
- `apps/web/src/app/globals.css`

Quedo validado con:

- `pnpm test:api:memory`
- `pnpm test:api:postgres`
- `pnpm test:web`
- `pnpm --filter @detectives/web typecheck`

### 20. Inventario de namespaces y forks encadenados

El runtime audit ya no depende de que la web recuerde localmente que forks se fueron creando durante la sesion.

Ahora el endpoint expone un inventario completo de namespaces activos del thread con:

- `checkpointNs`
- `kind` (`root` o `fork`)
- `depth`
- `checkpointCount`
- `latestCheckpointId`
- `sourceCheckpointNs`
- `sourceCheckpointId`

Ese inventario se deriva directo desde el checkpointer, tanto en `memory` como en `postgres`, asi que no hace falta un store lateral solo para tooling.

Ademas, al crear un fork interno ahora queda persistido en metadata el origen inmediato de esa rama:

- namespace fuente
- checkpoint fuente

Con eso ya se pueden reconstruir forks encadenados y no solo ramas hijas del root.

La vista interna de `Runtime debug` ahora usa ese inventario para mostrar:

- root y forks activos del thread
- profundidad del namespace actual
- checkpoint count por rama
- origen inmediato del fork activo

Con este corte queda cubierto el escenario de mas de un namespace interno activo sobre el mismo thread y ya no depende de estado efimero de la UI.

Eso quedo implementado en:

- `packages/contracts/src/index.ts`
- `apps/api/src/modules/investigations/investigation-runtime.graph.ts`
- `apps/api/test/support/investigation-flow-fixture.mjs`
- `apps/api/test/investigation-flow.test.mjs`
- `apps/web/src/components/case-desk.tsx`
- `apps/web/test/api-client.test.mjs`

Quedo validado con:

- `pnpm test:api:memory`
- `pnpm test:api:postgres`
- `pnpm test:web`
- `pnpm --filter @detectives/web typecheck`

### 21. Segundo tipo real de interrupcion para acusacion guiada

El runtime ya no depende solo de `player_choice` para pausar y reanudar decisiones del jugador.

Ahora existe tambien una interrupcion real de `accusation_review` con payload de resume mas rico:

- `POST /v1/investigations/:sessionId/interrupts/accusation-review` pausa el thread con sospechosos visibles
- `POST /v1/investigations/:sessionId/interrupts/accusation-review/resume` reanuda con `suspectId` y `rationale`
- mientras esa interrupcion esta pendiente no se pueden mandar mensajes ni acusaciones directas

Este segundo corte ya no resume solo una opcion discreta como `choiceId`.
La reanudacion ejecuta una acusacion real dentro del runtime graph:

- valida que el sospechoso siga visible en la pausa activa
- exige una `rationale` explicita
- resuelve la acusacion via `submitAccusationForCase`
- actualiza runtime y sesion en el mismo resume
- deja trazas auditables en checkpoints con `accusationReviewStage`

Tambien quedo endurecido fuera del grafo principal:

- `runtime_state` persistido ya rehidrata `player_choice` y `accusation_review`
- la web tolera un `pendingInterrupt` distinto sin romper la UI actual
- el cliente web ya expone llamadas dedicadas para este interrupt

Eso quedo implementado en:

- `packages/contracts/src/index.ts`
- `apps/api/src/modules/investigations/investigation-runtime.graph.ts`
- `apps/api/src/modules/investigations/investigations.service.ts`
- `apps/api/src/modules/investigations/investigations.controller.ts`
- `apps/api/src/modules/investigations/investigations.repository.ts`
- `apps/api/src/modules/investigations/dto/resume-accusation-review-interrupt.dto.ts`
- `apps/api/test/support/investigation-flow-fixture.mjs`
- `apps/api/test/investigation-flow.test.mjs`
- `apps/web/src/lib/api.ts`
- `apps/web/src/components/case-desk.tsx`
- `apps/web/test/api-client.test.mjs`

Quedo validado con:

- `pnpm test:api:memory`
- `pnpm test:api:postgres`
- `pnpm test:web`

### 22. Subgraphs grandes separados del runtime principal

El runtime principal dejo de cargar tambien con los tramos largos de mensajes y acusaciones.

Ahora el grafo root queda mas chico y cumple un rol mas explicito:

- sincroniza el `runtime_state` al entrar
- routea por accion
- delega la ejecucion larga a subgraphs dedicados

Quedaron separados como subgraphs propios:

- `synchronize_flow`
- `message_flow`
- `accusation_flow`

Ademas, la auditoria interna ahora deja trazas explicitas para esos flows con:

- `messageFlowStage`
- `accusationFlowStage`

Eso permite ubicar en checkpoints donde termina cada tramo grande sin depender solo de nombres de nodos internos.

Restriccion tecnica detectada en este corte:

- los flujos que usan `interrupt()` no pueden colapsarse hoy como un unico subgraph anidado sin perder el estado `staged` en el grafo padre
- por eso `player_choice` y `accusation_review` conservan la pausa/reanudacion en el grafo principal
- la resolucion especifica por tipo sigue yendo por subgraphs dedicados cuando no cruza una pausa anidada

Tambien se filtro del inventario publico de namespaces el `checkpoint_ns` efimero que LangGraph crea para subgraphs compilados, para no mezclar esos namespaces tecnicos con los forks internos reales del tooling.

Eso quedo implementado en:

- `apps/api/src/modules/investigations/investigation-runtime.graph.ts`
- `apps/api/test/support/investigation-flow-fixture.mjs`
- `apps/api/test/investigation-flow.test.mjs`

Quedo validado con:

- `pnpm test:api:memory`
- `pnpm test:api:postgres`

### 23. Primer routing interno por escena dentro de los flows principales

El corte siguiente deja de tratar `message_flow` y `accusation_flow` como bloques grandes sin semantica de escena visible.

Ahora esos flows siguen existiendo como entrypoints por accion, pero delegan a subgraphs internos segun la escena operativa que realmente ejecutan:

- `message_flow` prepara el turno y routea por `scene.kind`
- cada escena de mensaje deja trazas explicitas con `sceneFlowKind` y `sceneFlowStage`
- `accusation_flow` aplica la acusacion y despues routea la finalizacion por escena de outcome

En este primer corte quedaron cubiertos con trazas auditables:

- interrogatorio para mensajes dirigidos a personajes visibles
- analisis cuando una acusacion cae en outcome parcial
- acusacion cuando una acusacion sigue abierta
- resolucion cuando la acusacion cierra el caso

Con esto la auditoria ya no solo sabe que corrio `message` o `accusation`.
Tambien puede ver en que escena efectiva termino cada paso del runtime, lo que deja el terreno listo para meter logica especifica por escena sin volver a mezclarla en nodos monoliticos.

Eso quedo implementado en:

- `apps/api/src/modules/investigations/investigation-runtime.graph.ts`
- `apps/api/test/support/investigation-flow-fixture.mjs`

Quedo validado con:

- `pnpm test:api:memory`
- `pnpm test:api:postgres`

### 24. Primer enriquecimiento real de escenas sobre runtime

`fieldwork`, `analysis` y `resolution` dejaron de ser solo etiquetas de routing con trazas.

Ahora esas escenas aplican logica operativa real sobre el `runtime_state`:

- `fieldwork` ordena frentes activos y ancla el siguiente paso en leads y evidencia ya visible
- `analysis` reabre teoria despues de una acusacion parcial, ajusta sospecha sobre implicados visibles y reordena choices hacia revisiones o nueva acusacion
- `resolution` fija un cierre narrativo mas fuerte en journal, summary y metrica social del acusado correcto

Tambien las `pendingChoices` dejaron de salir de una heuristica casi identica para cualquier fase.
Ahora cambian segun la escena:

- `fieldwork` evita empujar una acusacion temprana y prioriza abrir o anclar lineas
- `analysis` prioriza revisar, presionar o acusar segun el estado real de la teoria
- `resolution` conserva el cierre sin sugerencias nuevas

Con esto el runtime deja de saber solo "en que escena esta" y empieza a comportarse distinto segun esa escena, sin mover canon ni desbloqueos fuera del `case-engine`.

Eso quedo implementado en:

- `apps/api/src/modules/investigations/investigation-runtime.graph.ts`
- `apps/api/test/support/investigation-flow-fixture.mjs`
- `apps/api/test/investigation-flow.test.mjs`

Quedo validado con:

- `pnpm test:api:memory`
- `pnpm test:api:postgres`

### 25. Semantica real en `briefing`, `interrogation` y `accusation`

El runtime dejo de tratar esas escenas como un unico bloque casi plano de "preparar turno -> pedir reply -> aplicar".

Ahora existe un corte mas explicito entre pasos deterministas y paso de worker:

- `briefing`, `interrogation` y `accusation` preparan primero contexto de escena propio
- esa preparacion scopea foco de personajes, evidencia y notas antes de llamar al worker
- la decision de llamar o no al worker queda marcada aparte del cierre de runtime
- la auditoria ahora conserva `sceneSemantics` junto con `sceneFlowKind` y `sceneFlowStage`

Ademas, cada una de esas escenas ya mete semantica operativa real sobre `runtime_state`:

- `briefing` ordena siguiente frente, ancla hipotesis inicial y prioriza contactos sobre acusaciones
- `interrogation` diferencia mejor entre testigos y sospechosos, endurece `trust` o `suspicion` segun la escena y reordena choices para el siguiente cruce
- `accusation` ya no sirve solo para resolver outcomes: tambien tensiona teoria antes de acusar y sostiene una acusacion fallida sin sacar la partida de esa escena por accidente

Con esto quedan mas claros dos limites internos:

- que parte del flow prepara y reduce contexto de forma determinista
- que parte del flow solo usa al worker para redactar, no para decidir canon ni transiciones

Eso quedo implementado en:

- `apps/api/src/modules/investigations/investigation-runtime.graph.ts`
- `apps/api/test/support/investigation-flow-fixture.mjs`

Quedo validado con:

- `pnpm test:api:memory`
- `pnpm test:api:postgres`

### 26. Ventana de contexto y `dialoguePolicy` scene-aware antes del worker

El runtime ya no se limita a scopear foco de personajes y evidencia antes de llamar al worker.

Ahora `briefing`, `interrogation` y `accusation` pasan por un segundo corte determinista que ajusta la forma de hablar de la escena antes de pedir redaccion:

- reduce `recentThreadMessages` y `notes` con una ventana distinta por escena
- refuerza el `objective` visible del `scene`
- mezcla una `dialoguePolicy` scene-aware con objetivos, limites de disclosure y redirecciones propias

Eso endurece el limite entre lo que el runtime decide y lo que el worker solo redacta:

- `briefing` obliga a ordenar frentes visibles y evita empujar una acusacion como si el caso ya cerrara
- `interrogation` separa mejor presion sobre sospechosos de ordenamiento de testimonio en testigos
- `accusation` tensa teoria o marca faltantes sin dejar que el worker dicte condena o cierre canonico

Internamente, el tramo previo al worker ya queda partido en:

- preparacion de semantica de escena
- scope de contexto operativo
- scope de policy y disclosure
- decision de llamar o no al worker

Con esto el snapshot final del runtime deja visible no solo la escena efectiva, sino tambien el contexto ya recortado y la policy resultante que llego al worker.

Eso quedo implementado en:

- `apps/api/src/modules/investigations/investigation-runtime.graph.ts`
- `apps/api/test/support/investigation-flow-fixture.mjs`
- `apps/api/test/investigation-flow.test.mjs`

Quedo validado con:

- `pnpm test:api:memory`
- `pnpm test:api:postgres`

### 27. Tramos scene-aware tambien en `fieldwork`, `analysis` y `resolution`

El runtime ya no deja a `fieldwork` y `analysis` como escenas todavia tratadas por un flow estandar de mensaje.

Ahora esas escenas tambien pasan por un pre-worker determinista equivalente:

- preparan `sceneSemantics` propias antes del worker
- recortan contexto operativo y policy de respuesta antes de redactar
- dejan el `preparedTurn` final con `thread`, `notes` y `dialoguePolicy` ya scopeados por escena

Ademas, los outcomes de acusacion para `analysis` y `resolution` ya no quedan marcados solo por la semantica generica de `submission_commitment`.
Ahora tienen una preparacion de outcome propia:

- `analysis` guarda un mode explicito de teoria reabierta
- `resolution` guarda un mode explicito de caso cerrado

Con esto el runtime ya cubre con preparacion scene-aware real a todas las escenas operativas principales:

- `briefing`
- `fieldwork`
- `interrogation`
- `analysis`
- `accusation`

Y deja a `resolution` con cierre determinista mas expresivo dentro del flow de acusacion, sin abrir interaccion nueva despues del caso resuelto.

Eso quedo implementado en:

- `apps/api/src/modules/investigations/investigation-runtime.graph.ts`
- `apps/api/test/support/investigation-flow-fixture.mjs`
- `apps/api/test/investigation-flow.test.mjs`

Quedo validado con:

- `pnpm test:api:memory`
- `pnpm test:api:postgres`

### 28. Superficie interna dedicada para `Runtime Lab`

La auditoria interna dejo de vivir solo como un bloque potencialmente embebido dentro de la mesa principal.

Ahora existe una superficie interna dedicada por sesion para inspeccionar el thread de runtime:

- ruta web interna ` /runtime/:sessionId `
- carga inmediata del audit al entrar
- replay guiado, comparacion y fork interno en una pantalla separada del flujo de gameplay
- resumen corto del runtime en la mesa principal con acceso directo al laboratorio

Con este corte la mesa deja de ser el lugar donde tiene que convivir toda la navegacion tecnica de checkpoints:

- jugar sigue ocurriendo en la mesa principal
- inspeccionar forks, replay y diff vive en un espacio propio
- el tooling interno ya no depende de ensanchar la UI principal cada vez que crece el runtime audit

Eso quedo implementado en:

- `apps/web/src/app/runtime/[sessionId]/page.tsx`
- `apps/web/src/components/runtime-audit-workbench.tsx`
- `apps/web/src/components/case-desk.tsx`
- `apps/web/src/app/globals.css`

Quedo validado con:

- `pnpm test:web`
- `pnpm --filter @detectives/web typecheck`

### 29. Pruning manual de forks internos sobre namespaces persistidos

La auditoria interna ya no depende solo de crear forks y dejarlos crecer hasta que alguien limpie tablas a mano.

Ahora existe un corte interno explicito para limpiar forks viejos del thread sin tocar el namespace root:

- `POST /v1/investigations/:sessionId/runtime/forks/prune`
- el pruning opera solo sobre namespaces `fork:*`
- `root` nunca entra en la limpieza
- se puede conservar explicitamente uno o mas namespaces de fork mientras se elimina el resto

Con este corte queda cubierta una primera politica operativa de retencion:

- limpieza manual y deliberada, no automatica
- segura para `memory` y `postgres`
- accesible desde el `Runtime Lab`, conservando el namespace activo cuando corresponde

Tambien quedaron endurecidas las regresiones para verificar:

- que el root no se toca al limpiar forks
- que el namespace conservado sigue siendo auditable
- que el namespace prunado deja de aparecer en el inventario y deja de resolverse por audit

Eso quedo implementado en:

- `packages/contracts/src/index.ts`
- `apps/api/src/modules/investigations/investigation-runtime.checkpointer.ts`
- `apps/api/src/modules/investigations/investigation-runtime.graph.ts`
- `apps/api/src/modules/investigations/investigations.service.ts`
- `apps/api/src/modules/investigations/investigations.controller.ts`
- `apps/api/src/modules/investigations/dto/prune-runtime-forks.dto.ts`
- `apps/api/test/support/investigation-flow-fixture.mjs`
- `apps/api/test/investigation-flow.test.mjs`
- `apps/web/src/lib/api.ts`
- `apps/web/src/components/runtime-audit-workbench.tsx`
- `apps/web/test/api-client.test.mjs`

Quedo validado con:

- `pnpm test:api:memory`
- `pnpm test:api:postgres`
- `pnpm test:web`
- `pnpm --filter @detectives/contracts typecheck`
- `pnpm --filter @detectives/web typecheck`

### 30. Telemetria interna de pasos de worker por scene flow

El runtime audit ya no obliga a inferir a mano desde checkpoints si un flow de escena paso por worker, si lo salteo o si hipoteticamente empezo a pedir mas de una llamada.

Ahora la API agrega `workerTelemetry` sobre el namespace auditado con:

- cantidad total de runs scene-aware completados
- cantidad de runs con `worker selected` vs `worker skipped`
- cantidad total de llamadas al worker ya ejecutadas en esos runs
- `maxWorkerCallCount` y `multiWorkerRunCount` para detectar si aparece un flow con mas de un paso de worker
- agregados por escena y lista corta de runs recientes

Para que esa medicion no dependa de stages intermedios que no siempre sobreviven al snapshot final, el runtime graph ahora deja dos senales deterministas por run de mensaje:

- `workerRoute`
- `workerStepCount`

Con eso el `Runtime Lab` puede mostrar rapido:

- si el namespace activo ya tiene algun run multi-step real
- en que escenas se usa o se saltea el worker
- cuales fueron los ultimos runs medidos sin abrir checkpoint por checkpoint

Eso quedo implementado en:

- `packages/contracts/src/index.ts`
- `apps/api/src/modules/investigations/investigation-runtime.graph.ts`
- `apps/api/test/support/investigation-flow-fixture.mjs`
- `apps/api/test/investigation-flow.test.mjs`
- `apps/web/src/components/runtime-audit-workbench.tsx`
- `apps/web/test/api-client.test.mjs`

Quedo validado con:

- `pnpm test:api:memory`
- `pnpm test:api:postgres`
- `pnpm test:web`
- `pnpm --filter @detectives/web typecheck`

### 31. Recomendacion derivada por escena para estrategia de worker

La telemetria interna dejo de ser solo un tablero de conteos.

Ahora el runtime audit deriva una lectura operativa por escena y por namespace para decidir mejor el siguiente corte:

- `gather_more_data` cuando todavia no hay historial suficiente
- `keep_single_step` cuando la escena ya muestra estabilidad con una sola llamada
- `explore_multi_step` cuando aparezca evidencia real de mas de un paso de worker

La API ahora devuelve esa recomendacion con:

- decision global del namespace auditado
- confianza (`low`, `medium`, `high`)
- razon corta explicita
- rates por escena (`workerSelectionRate`, `workerSkipRate`, `averageWorkerCallCount`)

El `Runtime Lab` ya no obliga a leer los numeros y sacar la conclusion a mano.
Ahora muestra:

- decision global sobre estrategia de worker
- confianza de esa decision
- desglose scene-aware con razon por escena

Con esto el siguiente debate deja de ser abstracto.
Si una escena sigue cayendo en `gather_more_data`, todavia no conviene complejizarla.
Si una escena pasa a mostrar senales reales de multi-step, ya queda marcada por el tooling interno antes de tocar el flow.

Eso quedo implementado en:

- `packages/contracts/src/index.ts`
- `apps/api/src/modules/investigations/investigation-runtime.graph.ts`
- `apps/api/test/support/investigation-flow-fixture.mjs`
- `apps/web/src/components/runtime-audit-workbench.tsx`
- `apps/web/test/api-client.test.mjs`

Quedo validado con:

- `pnpm test:api:memory`
- `pnpm test:web`
- `pnpm --filter @detectives/contracts typecheck`
- `pnpm --filter @detectives/web typecheck`

### 32. Navegacion multi-sesion dentro del `Runtime Lab`

La superficie interna ya no obliga a volver al escritorio principal para abrir otra sesion.

Ahora la ruta dedicada del laboratorio:

- carga tambien el catalogo reciente de sesiones
- ubica la sesion actual dentro de ese orden por `updatedAt`
- permite saltar a sesiones mas recientes o mas antiguas del catalogo
- separa sesiones del mismo caso y sesiones recientes de otros casos

Con esto el `Runtime Lab` deja de ser solo una pantalla puntual para un `sessionId` aislado.
Pasa a funcionar tambien como superficie de exploracion entre varias sesiones:

- comparar rapido distintos threads sin rehacer navegacion externa
- moverse entre corridas del mismo caso desde un mismo lugar
- abrir otros labs recientes sin depender del escritorio principal

El backend no necesitaba un endpoint nuevo para este corte.
La web ya tenia `listInvestigations()` y este paso la reutiliza para exponer navegacion interna real sobre sesiones.

Eso quedo implementado en:

- `apps/web/src/app/runtime/[sessionId]/page.tsx`
- `apps/web/src/app/globals.css`
- `apps/web/test/api-client.test.mjs`

Quedo validado con:

- `pnpm test:web`
- `pnpm --filter @detectives/web typecheck`

### 33. Telemetria cruzada por caso para decidir estrategia de worker

La recomendacion de worker ya no depende solo de mirar una sesion aislada.

Ahora el runtime audit puede agregar historial reciente del mismo caso cruzando varias sesiones:

- `GET /v1/investigations/:sessionId/runtime?includeCaseTelemetry=true`
- `caseHistoryLimit` para acotar cuantas sesiones recientes entran en el agregado

Ese agregado:

- siempre toma el namespace `root` de cada sesion incluida
- resume `runCount`, `workerCallCount`, `multiWorkerRunCount` y `maxWorkerCallCount`
- deriva una decision global de estrategia de worker para el caso
- deriva decision por escena sobre historial cruzado
- deja visible que sesiones entraron en la muestra y cual es la sesion actual

Con este corte el `Runtime Lab` puede mostrar una diferencia que antes quedaba escondida:

- una sesion puntual puede seguir cayendo en `gather_more_data`
- pero el historial cruzado del mismo caso ya puede mostrar `keep_single_step`
- eso evita empujar un multi-step solo porque una corrida aislada todavia tiene poca muestra

Eso quedo implementado en:

- `packages/contracts/src/index.ts`
- `apps/api/src/modules/investigations/dto/get-runtime-audit.dto.ts`
- `apps/api/src/modules/investigations/investigation-runtime.graph.ts`
- `apps/api/src/modules/investigations/investigations.service.ts`
- `apps/api/test/support/investigation-flow-fixture.mjs`
- `apps/api/test/investigation-flow.test.mjs`
- `apps/web/src/lib/api.ts`
- `apps/web/src/components/runtime-audit-workbench.tsx`
- `apps/web/test/api-client.test.mjs`

Quedo validado con:

- `pnpm test:api:memory`
- `pnpm test:api:postgres`
- `pnpm test:web`
- `pnpm --filter @detectives/web typecheck`

## Impacto del Cambio

El proyecto ahora tiene dos niveles claros de orquestacion:

- `case-engine`: decide verdad, unlocks, acusaciones y contexto permitido
- `investigation runtime graph`: decide fase, escena, narrativa operativa y sugerencias de flujo

Eso permite crecer hacia escenas, elecciones e interrupciones sin tener que reescribir despues toda la capa de investigaciones.

## Lo Que Falta

### 1. Checkpointer persistente real para LangGraph

La persistencia durable ya quedo resuelta en PostgreSQL para el runtime graph principal.
El primer corte de fork/time-travel tambien quedo resuelto como tooling interno usando `checkpoint_ns`.
Ya existe tambien un primer pruning manual de forks internos por sesion sin tocar el namespace root.

Falta:

- decidir si eso algun dia se vuelve una operacion publica de producto o queda solo para tooling
- decidir si el pruning sigue siendo solo manual o si algun dia pasa a correr por politica automatica
- definir retencion por antiguedad, cantidad o profundidad para checkpoints/forks viejos
- decidir reglas para forks encadenados cuando se conserva una rama hija pero no su rama madre

### 2. Interrupciones reales de jugador

Ya existe una interrupcion real de `player_choice` con pausa/reanudacion persistida.
Ya existe tambien una segunda interrupcion real de `accusation_review` con `suspectId` y `rationale`.
Ya existe tambien un primer corte de subgraphs dedicados para `player_choice`.

Falta:

- decidir si ciertas interrupciones deben ser obligatorias o solo recomendadas
- decidir si otros tipos de interrupcion tambien deben aceptar payloads ricos y no solo ids
- hacer que una misma interrupcion pueda encadenar mas de una pausa antes de volver al runtime principal
- hacer que esos subgraphs puedan ejecutar mas de un paso real antes de volver al runtime principal

### 3. Escenas formales

Ya existe una primera capa de escenas explicitas para briefing, fieldwork, interrogation, analysis, accusation y resolution.

Falta:

- versionar transiciones entre escenas
- ligar personajes, evidencia y tono a reglas mas fuertes que el catalogo inicial
- exponer la escena formal fuera del worker cuando haga falta auditoria o UI interna

### 4. Subgraphs por tipo de flujo

Hoy el runtime principal ya routea a subgraphs grandes para:

- `synchronize`
- `message`
- `accusation`

Ya existe tambien un corte de subgraphs por resolucion para `player_choice`.
La pausa/reanudacion de `player_choice` y `accusation_review` sigue en el root graph por una limitacion practica de `interrupt()` anidado.
Ya existe tambien un primer enriquecimiento real por escena dentro de esos flows para `fieldwork`, `analysis` y `resolution`.
Ya existe tambien un pre-worker mas profundo en `briefing`, `interrogation` y `accusation`, con semantica, scope de contexto y scope de policy separados.
Ya existe tambien el mismo patron scene-aware para mensajes de `fieldwork` y `analysis`, y una preparacion de outcome especifica para `analysis` y `resolution` dentro de `accusation_flow`.
Ya existe tambien telemetria agregada de `workerRoute` y `workerStepCount` por run para medir esos scene flows en runtime audit.
Ya existe tambien una recomendacion derivada por escena para separar donde todavia falta muestra, donde conviene seguir single-step y donde algun dia apareceria senal real de multi-step.
Ya existe tambien una lectura cruzada por caso sobre sesiones recientes para distinguir falta de muestra local de una decision mas estable sobre el caso.

Falta profundizar por escena:

- seguir juntando historial hasta que alguna escena siga mostrando senal fuerte tambien en el agregado cruzado o marque evidencia real antes de probar un primer multi-step acotado
- decidir si `resolution` necesita algun flow adicional propio aunque la API hoy bloquee mensajes despues del cierre

Eso va a volver mas claro:

- que estado consume cada tramo
- que nodos son deterministas
- que nodos llaman al worker

### 5. Estado social y narrativo mas serio

Hoy `trustByCharacter` y `suspicionByCharacter` son metricas simples y locales.
Ya existe un primer uso scene-aware sobre `analysis` y `resolution`, pero sigue siendo una semantica inicial.

Falta:

- definir rangos y semantica estable
- decidir si impactan respuestas o solo UI
- evitar drift entre lo que muestra runtime y lo que realmente habilita el caso

### 6. Endpoints o vistas de auditoria

Ya existe un endpoint dedicado para inspeccionar runtime y checkpoints por sesion.
Ya existe tambien una primera vista interna en la web sobre ese endpoint.
Ya existe tambien seleccion de snapshots y fork interno de checkpoints desde API.
Ya existen tambien filtros por `source` y `step` y navegacion interna de namespaces/forks desde la web.
Ya existe tambien un primer replay guiado sobre forks internos dentro de esa misma vista.
Ya existe tambien un inventario persistente de namespaces para ramas encadenadas del mismo thread.
Ya existe tambien una superficie interna dedicada por sesion para abrir ese tooling fuera de la mesa principal.
Ya existe tambien navegacion multi-sesion desde esa misma superficie sin volver al escritorio.
Ya existe tambien una limpieza manual de forks viejos desde esa superficie interna.
Ya existe tambien un resumen interno de telemetria de worker por namespace y por escena dentro del `Runtime Lab`.
Ya existe tambien una decision derivada de estrategia de worker por escena dentro de esa misma superficie.
Ya existe tambien una lectura cruzada de sesiones recientes del mismo caso dentro de esa misma superficie para evitar decisiones apoyadas en una sola corrida.

Esa vista ya permite inspeccionar:

- fase
- escena
- journal
- decisiones sugeridas
- historial del runtime graph
- root y forks creados durante la sesion actual
- replay cronologico de un fork interno
- diff automatico entre pasos consecutivos del fork
- profundidad y origen inmediato del namespace activo
- salto directo entre sesiones recientes del laboratorio
- uso real del worker por escena y por run reciente
- decision operativa de worker por namespace y por escena

Falta profundizarla con:

- comparacion simultanea entre mas de dos ramas
- navegacion multi-sesion con filtros mas fuertes o agrupaciones mas ricas cuando el catalogo crezca
- filtros o cortes mas finos sobre que sesiones entran en el agregado cruzado cuando el volumen aumente

### 7. Postgres end-to-end sobre runtime

El flujo en memoria y PostgreSQL ya quedaron cubiertos.

Quedo validado con:

- `pnpm test:api:postgres`
- pruebas sobre persistencia y reanudacion de `runtime_state`
- smoke check sobre persistencia de checkpoints LangGraph por `session.id`

Falta:

- medir costo o retencion si el replay interno pasa a usarse de forma intensiva
- cubrir escenarios de ramas mas profundas con varias comparaciones simultaneas

### 8. Integracion del worker con escenas

Hoy el worker ya recibe `phase`, `currentSceneId` y una escena explicita con objetivo, tono y focos.
El runtime ya usa esa semantica tambien en un primer corte real para `briefing`, `interrogation` y `accusation`, con scope determinista previo de contexto antes del worker.
Ya existe tambien una `dialoguePolicy` scene-aware y una ventana de `thread`/`notes` mas chica para esas escenas.
Ya existe tambien ese mismo tratamiento para `fieldwork` y `analysis`.
`resolution` ya no usa worker en practica, pero si conserva una semantica de cierre mas explicita en el outcome de acusacion.
Ya existe tambien medicion interna por namespace para saber cuantas veces cada escena selecciono, salteo o completo un paso de worker.
Ya existe tambien una lectura derivada para decir si conviene seguir con una sola llamada, juntar mas datos o explorar multi-step por escena.
Ya existe tambien una lectura cruzada por caso para no tomar esa decision solo con una sesion puntual.

Falta:

- seguir midiendo hasta que alguna escena salga de `gather_more_data` tambien en el agregado por caso o empiece a mostrar una senal real de multi-step
- decidir si `resolution` debe seguir siendo solo cierre no interactivo o si algun dia necesita una superficie interna propia

## Proximo Corte Recomendado

El siguiente corte deberia ser:

1. evaluar comparacion multi-rama mas profunda dentro del `Runtime Lab`
2. decidir si el pruning manual debe escalar a una politica automatica por edad o volumen
3. seguir midiendo con el agregado cruzado por caso hasta que una escena sostenga senal suficiente y, recien ahi, probar un primer multi-step acotado

## Criterio de Continuidad

Si una mejora futura de LangGraph no fortalece al menos uno de estos puntos, no deberia entrar todavia:

- reanudacion real de partidas
- auditabilidad del runtime
- control de escenas
- decisiones del jugador con pausa/reanudacion
- multi-step real sin mover canon al LLM
