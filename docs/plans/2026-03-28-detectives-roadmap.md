# Detectives Roadmap

## Objetivo

Convertir la base actual en una vertical operable y extensible sin perder dos principios:

- la verdad del caso sigue en el backend y en el engine determinista
- el worker mejora interpretacion y tono, pero no decide canon ni desbloqueos

## Lo Ya Resuelto

- web, API y worker separados dentro del monorepo
- caso demo jugable de punta a punta
- persistencia opcional en PostgreSQL
- seed y schema iniciales para casos, personajes, evidencia, sesiones y acusaciones
- guardrails basicos para respuestas de personajes

## Prioridad 1: Cerrar la Vertical Jugable

Objetivo: pasar de una consola tecnica a una experiencia de investigacion mas clara.

- reemplazar entrada manual de `suspect id` por seleccion guiada
- mejorar exploracion de evidencia con foco en lectura, orden y contexto
- agregar continuidad de sesion: reanudar investigaciones y ver estado previo
- exponer progreso de desbloqueos y eventos del caso de forma mas legible
- cubrir el flujo principal con tests de API e integracion

Resultado esperado: una persona puede jugar el caso demo completo sin conocer ids internos ni depender de inspeccion tecnica.

Estado actual del tramo:

- seleccion guiada de sospechosos: resuelto en la web
- exploracion de evidencia con lectura y contexto: resuelto en la web
- continuidad de sesion y reanudacion: resuelto para sesiones en memoria y PostgreSQL
- progreso y eventos mas legibles: resuelto de forma base con estado, notas recientes y ledger de sesiones
- tests de API e integracion del flujo principal: resuelto para flujo base en modo memoria

Estado de la prioridad:

- Prioridad 1 cerrada para el MVP actual
- cualquier mejora extra de timeline o pulido visual ya no bloquea la vertical jugable

Proximo corte inmediato dentro de esta prioridad:

- opcional: decidir si hace falta una vista timeline mas explicita para eventos del caso o si el ledger actual alcanza para el MVP
- mover el foco principal a Prioridad 2: endurecer backend y worker

## Prioridad 2: Endurecer Backend y Worker

Objetivo: hacer confiable la capa conversacional antes de sumar complejidad.

- estandarizar errores, timeouts y fallback entre API y worker
- agregar trazabilidad por turno, sesion y personaje
- registrar eventos utiles para debugging y producto
- sumar observabilidad operativa y monitoreo basico: logs descriptivos, health checks utiles y puntos claros para detectar en que tramo se rompio el flujo
- consolidar un framework de testing para API y worker con helpers reutilizables, fixtures y ejecucion consistente en memoria y con PostgreSQL
- reforzar tests de regresion sobre prompts, seguridad y desbloqueos
- mantener LangGraph como orquestador liviano hasta que haya un flujo multi-step real

Resultado esperado: las respuestas fallan de manera controlada, son auditables y no rompen la investigacion.

Estado actual del tramo:

- errores, timeouts y fallback: resuelto de base con `replyTrace` tipado entre API y worker, fallback controlado y regresiones sobre `worker_timeout`, `provider_error`, `provider_timeout` y `guardrail_refusal`
- trazabilidad por turno, sesion y personaje: resuelto de base con eventos enriquecidos y metadata de reply en la API
- observabilidad operativa: resuelto de base con logs estructurados en API y worker, warnings cuando hubo fallback, health checks con informacion util y decision explicita de no exportar metricas ni depender de servicios externos por ahora
- auditoria interna del flujo: resuelto de base con metadata persistida en mensajes para reply traces, desbloqueos y acusaciones, reutilizable para debugging local e inspeccion de sesiones
- framework de testing compartido: resuelto de base con harness reutilizable, helpers para API y worker y fixtures comunes para flujo de investigacion
- ejecucion consistente en memoria y PostgreSQL: resuelto de base con el mismo test de flujo para ambos modos y seed reseteable para pruebas sobre PostgreSQL
- regresiones extra sobre prompts, seguridad y desbloqueos: resuelto de base con cobertura sobre personajes y sospechosos bloqueados, idempotencia de desbloqueos, casos inexistentes, `local_provider`, `blank_reply` y rechazos por guardrails

Estado de la prioridad:

- Prioridad 2 cerrada para el MVP actual
- la capa conversacional ya tiene fallback controlado, trazabilidad interna, observabilidad local y cobertura base suficiente para seguir sin bloquear el roadmap

Proximo corte inmediato dentro de esta prioridad:

- opcional: decidir si hace falta una vista o endpoint de auditoria para consultar esta metadata interna sin inspeccion manual
- opcional: reforzar la semantica de eventos y metadatos para producto/debugging sin perder el limite de no depender de servicios externos
- mover el foco principal a Prioridad 3: preparar media real

## Prioridad 3: Preparar Media Real

Objetivo: habilitar evidencia no textual sin meter procesamiento avanzado demasiado pronto.

- definir object storage para archivos de evidencia
- extender metadata de evidencia para assets y derivados
- agregar ingestion simple de media al catalogo de casos
- dejar preparado el punto de entrada para jobs asincronicos

Resultado esperado: el sistema puede manejar documentos, imagenes o audio reales aunque el procesamiento enriquecido llegue despues.

Estado actual del tramo:

- object storage resuelto de base con adapter de storage y backend local configurable
- metadata de evidencia resuelta de base con `asset`, `derivatives` y estado de media en contratos, case engine y PostgreSQL
- ingestion simple resuelta de base en la API para asociar archivos reales a evidencia existente del caso
- punto de entrada para jobs asincronicos resuelto de base con tabla `evidence_processing_jobs` y derivados marcados como `pending`

Estado de la prioridad:

- Prioridad 3 cerrada de base para el MVP tecnico actual
- falta endurecimiento productivo, providers de object storage remotos y procesamiento real, pero eso ya no bloquea manejar media real dentro del sistema

Proximo corte inmediato dentro de esta prioridad:

- opcional: sumar un provider S3-compatible o MinIO para no depender solo de storage local
- mover el foco principal a Prioridad 4: pipeline de procesamiento para OCR y transcripcion

## Prioridad 4: Pipeline de Procesamiento

Objetivo: sumar OCR y transcripcion cuando ya exista media real que lo justifique.

- jobs para OCR de documentos e imagenes
- jobs para transcripcion de audio
- persistencia de derivados y metadatos procesados
- reglas claras sobre que informacion pasa a estar disponible para el engine

Resultado esperado: nueva evidencia procesada sin romper el control canonico ni mezclar datos no auditados.

## Diferidos

Estos puntos no se eliminan, pero no deberian ir antes de las prioridades anteriores:

- embeddings y busqueda semantica
- voz productiva con STT/TTS
- herramientas de autoria avanzadas
- multiples casos con panel editorial

## Criterio de Decision

Si una mejora no fortalece al menos uno de estos ejes, no deberia entrar al tramo inmediato:

- jugabilidad del caso demo
- confiabilidad operativa
- capacidad de agregar evidencia real
- auditabilidad del estado de investigacion
