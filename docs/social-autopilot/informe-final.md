# Piloto automático y estrategia de redes: informe final

Rama `feat/social-autopilot-engine`, 16 de diciembre de 2026. El diseño completo y la tabla de la API están en [architecture.md](architecture.md).

## Resultado

El piloto automático del sitio llega ahora hasta las redes: planifica, escribe, revisa, aprueba, programa y publica, o dice qué lo impide. Está probado con redes simuladas. **No se ha publicado nada en una cuenta real**, así que la entrega real en X, Instagram y Facebook queda por comprobar.

Al desplegar, los sitios que ya existen no cambian de comportamiento automático. Cada uno queda pendiente de que una persona revise sus modos en Redes → Automatización. Hasta entonces no se planifica, escribe ni publica nada solo.

## Causas comprobadas

1. El piloto automático no tenía ningún paso de redes. `advanceAutopilotProject` solo lo mencionaba y `socialJobsCreated` valía siempre 0.
2. El modo de redes y el modo del sitio iban por separado. Publicar exigía piloto automático en el sitio, así que en un sitio asistido una publicación aprobada volvía a «lista» sin avisar.
3. El proceso que publica en redes no volvía a comprobar nada antes de enviar.
4. No había parada de emergencia.
5. Las llamadas de IA de redes no pasaban por los presupuestos ni se anotaban como gasto.
6. Los prompts de redes estaban fijos en el código, ignoraban la biblioteca, no guardaban su versión y mezclaban el texto del artículo con las instrucciones.
7. Los temas eran cuatro categorías fijas, elegidas a partir del identificador de la versión.
8. Otros fallos: reintentos contados dos veces, textos anteriores perdidos al regenerar, respuestas inválidas guardadas, límites diarios que no se aplicaban, publicaciones de Facebook enviadas a Instagram con Ayrshare y cifras no disponibles mostradas como cero.

## Arquitectura

| | Antes | Ahora |
|---|---|---|
| Permiso para publicar | Varias comprobaciones sueltas | Una política única (`social-policy.ts`) para planificar, escribir, programar y publicar |
| Modo por red | Aprobar o automático, aparte del sitio | Heredar, desactivada, manual, asistida o piloto automático |
| Antes de enviar | Nada | Se vuelve a comprobar la política, la cuenta, el límite y la parada |
| Qué publicar | Cuatro categorías | Estrategia con versiones por espacio, sitio, red y campaña |
| Prompts | Fijos en el código | 15 piezas editables, con versiones y prioridad clara |
| Por qué se hizo | Sin registro | Decisiones que no se pueden modificar, con motivos, fuente, modelo y coste |
| Resultados | Cifras sueltas | Medido, estimado, no disponible o datos insuficientes |

## Qué se puede hacer

- **Resumen:** qué frena cada red, qué espera tu aprobación, qué sale después y cuánto se gasta en IA.
- **Calendario:** planificar sin gastar IA, mover, saltar, «Escribir ahora» y crear publicaciones sin artículo.
- **Publicaciones:** motivos, controles de calidad, ajustes propios, reescribir solo una parte y recuperar versiones.
- **Estrategia:** objetivos, públicos, temas, tono, frecuencia y límites, con plantillas, vista previa, versiones y campañas.
- **Automatización:** modo de cada red, causas del bloqueo, revisión inicial y parada de emergencia.
- **Prompts:** crear, duplicar, ver antes de usar, probar, publicar, asignar, restaurar y retirar. Las reglas obligatorias se muestran, pero no se editan.
- **Resultados:** cifras por grupo y propuestas de mejora, que se aplican como una versión nueva de la estrategia.
- **Conexiones y ajustes:** conexión guiada de X y Meta, y publicación manual gratuita en X.

## Archivos, base de datos y API

- **Servidor:** módulos `src/studio/social-*.ts` y `routes-social-*.ts`, y cambios en la publicación, la automatización y sus procesos.
- **Studio:** `pages/social/*`, `components/social/*` y `services/i18n-social/*`.
- **Base de datos:** dos migraciones, `20261216100000_social_prompt_surfaces` y `20261216100100_social_autopilot_engine`. Añaden cinco tablas (estrategias, sus versiones, decisiones, versiones de textos y optimizaciones) y columnas para los modos, la revisión pendiente y la parada. No borran datos.
- **API:** rutas nuevas bajo `/v2` para política, estrategia, campañas, calendario, publicaciones, prompts, capacidades, resultados y parada. La tabla está en [architecture.md](architecture.md).

## Pruebas

| Comprobación | Resultado |
|---|---|
| Pruebas completas del servidor | 115 de 116 archivos. Se ejecutaron antes de los últimos arreglos |
| Archivos de redes y publicación, con el código final | 26 de 26 |
| Pruebas de Studio | 132 de 132 |
| Compilación de producción de Studio | Correcta, con avisos. Dos archivos CSS superan su límite recomendado en 147 y 307 bytes |
| Migración, marcha atrás y nueva aplicación en una base desechable | Correctas |
| Uso de los controles principales en un sitio desechable | Correcto tras arreglar lo encontrado |
| `social-studio.spec.ts` | 5 de 5 en el sitio desechable. En la última ejecución, 3 correctas y 2 omitidas |
| `social-meta.spec.ts` | 1 de 1. No se repitió con el código final |

Las dos pruebas omitidas lo están a propósito. Una crea un texto con IA de pago y necesita `E2E_ALLOW_AI=1`. La otra cambia el modo de una red y necesita un sitio con la revisión ya aceptada.

**Fallos que ya existían antes de esta rama:**

- `seo-manager.test` no termina: pasan 11 de sus 12 pruebas. Ocurre igual con el código anterior, en el mismo equipo.
- En `studio-integration-acceptance.spec.ts`, «responsive workspace navigation» y «every workspace subsection» buscan nombres en inglés que la interfaz ya no usaba. Se comprobó leyendo el código anterior.

En ese mismo archivo, la prueba «new navigation retains social settings…» pasa la parte de redes y se detiene después, en el enlace «Historial» de la cola de revisión. No se ha comprobado si ya fallaba antes.

## Sin comprobar y limitaciones

- Publicación, conexión y lectura de cifras con cuentas reales. El formato de hilos y las cifras de Ayrshare tampoco se han contrastado.
- Las imágenes generadas solo se han probado con un proveedor simulado.
- Reddit y Quora siguen siendo borradores manuales.
- Las visitas a la web y los seguidores ganados aparecen siempre como «No disponible».
- Facebook no tiene un límite diario propio de la plataforma; se aplica el de la estrategia.
- La pantalla no dice quién activó la parada de emergencia. El dato queda en la auditoría.
- Salir de Estrategia con cambios sin guardar solo avisa al cerrar la pestaña, no al cambiar de sección.
- El límite diario del optimizador se guarda en memoria y se pierde al reiniciar.

## Despliegue

1. Hacer una copia de la base de datos.
2. Revisar las publicaciones de redes ya aprobadas y con hora. Saldrán a su hora, también en sitios asistidos donde antes se quedaban paradas.
3. Fusionar el PR y lanzar `deploy-production` con `main`.
4. En cada sitio, abrir Redes → Automatización, revisar los modos y aceptarlos.
5. Empezar con una sola red en modo asistido y comprobar una publicación real antes de usar el piloto automático.

## Marcha atrás

Para frenar sin desplegar basta la parada de emergencia del sitio. Detiene también la web y lo manual.

Para volver a la versión anterior:

1. Parar la API y los procesos, y hacer una copia.
2. Desplegar la versión anterior con `rollback-production`.
3. Ejecutar `prisma/migrations/20261216100100_social_autopilot_engine/rollback.sql` y borrar las dos filas de `_prisma_migrations`.

Se pierden las estrategias, las decisiones, las versiones de textos y las optimizaciones. Los ajustes anteriores se conservan.

## Veredicto

**PARCIAL.** El sistema funciona de principio a fin con redes simuladas y en la interfaz real. Falta comprobar una publicación en una cuenta autorizada de cada red.

**No hay veredicto independiente.** Siguiendo la norma del proyecto no se hizo una revisión independiente: las pruebas las ejecutaron agentes del mismo equipo que escribió el código.
