# SEO-V2-07 — Preparación para producción, validación económica y aceptación final

Fecha: 2026-12-01. Rama: `feat/seo-v2-07-final-acceptance`, creada desde `feat/seo-v2-06-seo-operations-ux` (`5fcb773`). SEO-V2-06 no está fusionado en `main`; este hito se apoya en él. Sin subir ni fusionar.

## Veredicto: PARTIAL. Producción: **NO-GO**

| Preparación | Estado | Motivo |
|---|---|---|
| Ingeniería | **Lista** | 808 de 808 pruebas de backend, 88 de 88 de Studio, migraciones sin diferencias, fallos y seguridad cubiertos por prueba |
| Proveedores en vivo | **Validada (AnyAPI)** | DataForSEO no se usa (decisión del 2026-12-01). Validación real de AnyAPI con 2 USD autorizados: 47 peticiones, 0 errores, 0,52561 USD; saldo, respuestas y registro coinciden. Detalle en la Fase 2 |
| Licencias comerciales | **Aprobada por el responsable para AnyAPI** | El responsable autoriza el uso de AnyAPI (2026-12-01). Tavily y Firecrawl, solo si se usan para noticias y fuentes |
| Economía | **Cumplida con precios reales** | Alta de un sitio: mediana 0,04–0,15 USD, peor caso 0,35 (objetivo 0,50). Mes: mediana 0,007–0,03, peor caso 0,07 (objetivo 0,25) |
| Autorización de despliegue | **No concedida** | |

El código se puede desplegar sin riesgo de gasto: arranca en la etapa 0 y no compra nada hasta que un administrador abre una etapa. Abrirla a clientes (etapa 2 o superior) exige los derechos comerciales que hoy faltan.

## Fase 1 — Auditoría de integración

- **Ninguna llamada de pago fuera del gestor y del gobernador.** La única salida a un proveedor es `seo-manager.ts` (`provider.run`). La consulta de saldo es gratuita y solo la lanza un administrador. Ningún script, worker, herramienta del asistente ni semilla llama a un proveedor.
  Una prueba (`seo-policy.test.ts`) impide que aparezca otra salida. La única excepción declarada es el simulador de escala, que solo escribe un libro sintético en bases `*seo_v2_07*`.
- La cadena completa existe, cada eslabón con su función: alta (`startOnboardingResearch`) → perfil → datos propios → disparadores → reserva → selección → normalización → conocimiento → oportunidades → plan → evidencias → redacción → publicación o mejora → Search Console → atribución → costes.
- Los datos históricos de DataForSEO se siguen leyendo (claves antiguas, prueba). DataForSEO sigue siendo seleccionable y su modo es el predeterminado. AnyAPI funciona sola (`anyapi_only`, prueba), con la automatización bloqueada en código.

Hallazgos y correcciones:

| Hallazgo | Gravedad | Corrección |
|---|---|---|
| Un administrador de workspace podía hacerse administrador de la plataforma: su proveedor SSO puede afirmar cualquier correo, y la plataforma solo miraba el correo | **Alta** | Una cuenta que entró por el SSO de un workspace nunca es administradora de la plataforma (`routes-admin.ts`), con prueba |
| Con credenciales en el entorno, el gasto empezaba solo al desplegar | Alta | Activación por etapas (0 a 4), cerrada por defecto y comprobada dentro de la reserva |
| Una licencia «sin verificar» permitía gastar con clientes | Alta | A partir de la etapa 2, sin uso comercial establecido no se llama (`commercial_rights_unverified`) |
| Secretos con valor público por defecto, también en producción (firma del proxy y cifrado de SSO) | Media | En producción, sin el secreto, falla (`getSecretEnv`) |
| SSRF: comprobación de destino, descubrimiento OIDC y verificación de publicación sin la lectura protegida | Media | `fetchTenantUrl`: en producción revisa cada redirección y la dirección al conectar |
| Sin límite de peticiones en las escrituras SEO | Media | 60 escrituras por minuto y persona (o clave); 429 |
| Ninguna alerta antes de agotar un presupuesto de plataforma; recuperación de reservas solo al reservar | Media | `seo-health.ts`: salud, alertas diarias y recuperación cada 10 minutos |
| Sin índice por sitio en el libro de reservas | Media | Índices `(target_site_id, created_at)` y `(provider_id, created_at)` |
| La ronda de investigación tomaba 3 ejecuciones por antigüedad: un workspace podía acaparar | Media | Una por workspace y ronda; 50 sitios por ronda, los que más esperan primero |
| AnyAPI: un 402 (sin saldo) retenía el máximo como cobro incierto | Baja | Cuenta como no cobrado (lo dice su documentación) |
| DataForSEO: una respuesta con otro esquema se guardaba como «sin datos» | Media | Ahora es `malformed_response`: no se guarda, se retiene el máximo |
| `PUT seo-research/profile` con un cuerpo vacío respondía 200 y se auditaba | Baja | 400 |
| El lector veía «Cambiar» en Investigación SEO | Baja | Oculto sin `projects.manage` |

## Fase 2 — Validación real de AnyAPI (2026-12-01)

DataForSEO no se usa. Con 2 USD autorizados por el responsable, por el camino de producción (reserva `authorized_test`, techo por petición, liquidación). Datos: [anyapi-live.json](SEO-V2-07/anyapi-live.json).

| Operación | USD por petición | Cobertura |
|---|---|---|
| keyword_metrics (10 palabras) | 0,01598 | es-ES y en-US 10 de 10; es-MX 7 de 10 |
| search_volume (10 palabras) | 0,108 fijo | 10 de 10 en los tres mercados |
| keyword_suggestions (50 filas) | 0,02296 | 50 filas en cada mercado |
| ranked_keywords | 0,016–0,031 | 100 filas es-ES, 57 es-MX, 4 en-US |
| serp_organic | 0,00044 | ~8,8 resultados directos, ninguno descartado; hasta 16 s |
| youtube_search | 0,00019 | ~19 vídeos |

- 47 peticiones, 0 errores, 0,52561 USD. Las 47 reservas quedan liquidadas; saldo 10,00622 → 9,48061.
- Volúmenes iguales entre operaciones; con el histórico de DataForSEO, 5 de 5 dentro del 25 %.
- Frente a Search Console (es-ES): el 91 % de las palabras posicionadas existen en Search Console, pero la posición coincide poco (Spearman 0,34): la posición del proveedor es una estimación, la de Search Console manda.
- Coste por sitio con precios reales: alta mediana 0,04–0,15 USD (peor 0,35), mes 0,007–0,03 (peor 0,07). Objetivos cumplidos con margen.

Defectos encontrados, corregidos el 2026-12-01 con prueba (seo-providers, seo-policy, seo-manager y seo-production pasan; dos pruebas de seo-production no se pudieron ejecutar por el entorno):
1. `anyapi.ts` (keyword_metrics, search_volume): las palabras pedidas que no vuelven no marcan el resultado como parcial; en es-MX se cobraron 10 y volvieron 7, y no se vuelven a pedir.
2. `anyapi.ts`: solo es-ES figura como mercado verificado; en-US y es-MX respondieron bien.
3. `anyapi.ts`: el aviso de serp_organic sobre enlaces descartados está desfasado.
4. `pricing.ts`: los máximos de serp y youtube están por encima del precio real (inofensivo).
5. La prueba real de administración usa una palabra y un mercado: no habría detectado 1 ni 2.
6. Sin fila de estado del proveedor, la petición se rechaza como `provider_disabled` sin más pista.

## Fase 3 — Validación económica (simulada)

Motor, gobernador y base de datos reales. El proveedor es simulado: un universo sintético facturado a precio de lista de DataForSEO, con el 20 % de nichos pobres. Intensidad *equilibrada*, 10 sitios por escenario (muestra corta para un p95). Alta y tres meses. USD:

| Escenario | Alta (mediana / p90 / p95) | Mes (mediana / p90 / p95) | Peticiones: alta, mes | Oportunidades cualificadas: alta, mes 3 | Coste por oportunidad cualificada / por artículo (mediana) | Sitios con menos de 15 al final |
|---|---|---|---|---|---|---|
| A nuevo, sin Search Console | 0,055 / 0,070 / 0,079 | 0,015 / 0,027 / 0,030 | 3, 0,7 | 11, 11 | 0,0026 / 0,0038 | 5 de 10 |
| B consolidado | 0,054 / 0,063 / 0,065 | 0,011 / 0,020 / 0,036 | 3, 0,7 | 25, 15 | 0,0021 / 0,0014 | 4 de 10 |
| C editorial, 30 al mes | 0,067 / 0,079 / 0,088 | 0,024 / 0,029 / 0,052 | 4, 1,3 | 27, 12 | 0,0026 / 0,0013 | 9 de 10 |
| D servicio local | 0,074 / 0,080 / 0,087 | 0,007 / 0,033 / 0,042 | 4, 0,3 | 14, 5 | 0,0029 / 0,0018 | 5 de 10 |
| E comercio electrónico | 0,074 / 0,078 / 0,085 | 0,014 / 0,027 / 0,045 | 4, 0,7 | 25, 9 | 0,0027 / 0,0012 | 8 de 10 |
| F varios países e idiomas | 0,075 / 0,263 / 0,263 | 0,013 / 0,038 / 0,046 | 4, 0,7 | 25, 16 | 0,0027 / 0,0017 | 4 de 10 |

- Ningún sitio llegó a un límite. El más caro: 0,263 USD de alta (F, cuatro mercados), cuatro veces la mediana.
- Reutilización: 40 a 112 respuestas servidas de lo guardado por sitio en tres meses.
- **Lo que limita la calidad no es el dinero**: C acaba corto en 9 de 10 sitios gastando una décima parte del objetivo, y en 4 de 4 en *intensiva*. Faltan temas que investigar, y un tema no se repite en 60 días.
- *Ligera* deja cuatro escenarios sin oportunidades cualificadas tras el alta.
- El coste de generar contenido no se ha simulado: **desconocido** aquí.

**Objetivos.** Se mantienen como objetivo 0,25 USD al mes y 0,50 de alta; los límites duros por defecto bajan a **0,75 y 1,50** (antes 3 y 2). En la simulación, el p95 queda muy por debajo de todos. Queda por validar con datos reales.
Si un sitio no alcanza calidad útil, se le da una asignación explícita o se publica menos; el valor por defecto no se sube para todos. Detalle en [cost-model.md](../cost-model.md).

## Fase 4 — Calidad frente a coste

Antes y después, sobre el mismo universo (mediana de tres meses). El flujo anterior se modela comprando ideas por tema, posiciones por competidor y una vista general en cada plan, sin reutilización:

| Escenario | Anterior | Nuevo | Diferencia |
|---|---|---|---|
| A | 0,385 | 0,086 | −78 % |
| B | 0,692 | 0,085 | −88 % |
| C | 0,631 | 0,136 | −78 % |
| D | 0,430 | 0,102 | −76 % |
| E | 0,810 | 0,107 | −87 % |
| F | 0,553 | 0,120 | −78 % |

El ahorro viene de no repetir compras: misma clave, mismo tema en 60 días, métricas que ya llegaron con el descubrimiento, lotes y parada al haber suficientes. Que no venga de investigar menos de lo necesario lo protege la política explícita de [cost-model.md](../cost-model.md#quality-against-cost):

- nunca se recortan la comprobación de hechos ni las fuentes;
- lo que falta se dice y no se rellena;
- los sitios caros se revisan, no se recortan.

Duplicados evitados en la prueba de escala: 1.000 peticiones idénticas, 1 compra. Diversidad, relevancia, utilidad editorial y calidad de fuentes **no se han medido con datos reales**.

## Fase 5 — Escala y concurrencia (simulada, una máquina de desarrollo)

| Sitios (reservas del mes) | Ciclos reserva-envío-cierre por segundo | p50 / p95 sin concurrencia | Pantallas más lentas |
|---|---|---|---|
| 100 (3.000) | 17–27 | 56 / 72 ms | 71 ms |
| 1.000 (30.000) | 11–15 | 85 / 109 ms | 249 ms |
| 10.000 (300.000) | 3,3–4,4 | 247 / 446 ms | Costes 1,6 s; salud 1,0 s |

- Presupuesto vinculante con 4 procesos × 16: se para en 0,4961 de 0,5 USD y nunca lo supera.
- Cancelar bajo carga: ningún envío posterior.
- Matar un worker: sus peticiones quedan como inciertas, ninguna se reenvía y ninguna se libera. No se ejercitó a 10.000 sitios: el proceso murió antes de enviar.
- Ronda de 50 sitios: 5,6 s; los 10.000 sitios, en 200 minutos, dentro de las 6 h previstas. Con un workspace que tiene el 80 % de las ejecuciones, recibe un tercio.
- Límite conocido: un único bloqueo serializa las reservas, a propósito, y la suma mensual global recorre la tabla (73 ms con 300.000 filas). Para 10.000 sitios bastan 0,004 peticiones por segundo de media. Con ráfagas de 64 a la vez se esperan 11,5 s.
  Contadores acumulados: solo si se superan unas 100.000 reservas al mes con ráfagas frecuentes.
- Esto **no es** capacidad medida en producción.

## Fase 6 — Fallos y recuperación

En `tests/seo-production.test.ts`, contra ambos adaptadores a través del gestor:

- Respuestas: 401, 402, 429, 500, 200 con HTML o con otro esquema, conexión cortada, timeout y respuesta parcial.
- Cobro por encima del máximo.
- Pérdida real de conexiones de PostgreSQL (`pg_terminate_backend`).
- Worker matado con `SIGKILL` tras enviar.
- Doble entrega, emergencia, proveedor desactivado, presupuestos agotados de sitio y plataforma.
- Search Console revocado (`invalid_grant`).

En todos los casos:

- nada se guarda como cero;
- lo ya sabido se sigue sirviendo;
- no se repite enseguida;
- lo que pudo cobrarse retiene su máximo;
- la salud lo refleja.

Pendiente, documentado:

| Caso | Comportamiento |
|---|---|
| Un 429 de DataForSEO sin coste en la respuesta | Se retiene como incierto: conservador, exige resolverlo con el extracto |
| Tras perder la base de datos | Unas 11 consultas fallan antes de que el pool se recupere. La reserva espera a su vencimiento (2 min) y queda incierta: el dinero no se pierde, la disponibilidad sí |

## Fase 7 — Seguridad y gobierno de datos

| Área | Resultado |
|---|---|
| Aislamiento por tenant y sitio | Correcto: un solo guardián en las rutas `/v2/sites/:siteId`, filtros por tenant y sitio. Prueba |
| Roles | Matriz en dev: administradores de workspace, editores y lectores reciben 403 en las 11 rutas de administración probadas; sin sesión, 401. Lectura 200; escritura 403 para el lector |
| Administración de plataforma | Corregida la escalada por SSO (ver Fase 1) |
| Secretos | AES-256-GCM, nunca en respuestas ni registros; producción exige los suyos |
| Claves de API de workspace | Tienen todos los permisos del workspace, nunca los de plataforma. Riesgo aceptado, anterior a este programa |
| Inyección SQL | Ningún SQL sin parámetros |
| SSRF | Corregidos los tres accesos sin protección; prueba con redirección a la IP de metadatos |
| Inyección desde contenido externo | Bloques de datos que el texto no puede cerrar; resultados no leídos no son evidencia (SEO-V2-05) |
| Auditoría | Toda acción de administración, incluida la etapa (`seo.rollout.updated`). Se guarda en el workspace del administrador, no en un registro de plataforma aparte |
| Retención | Licencia y código (90 días sin licencia); purga cada hora |
| Datos compartidos entre clientes | Apagado; requiere licencia que lo permita (ninguna) y dos administradores. Solo palabras exactas, sin decir de quién |
| Clientes | Sin importes ni nombres de proveedor, comprobado en dev con cuatro roles |
| Copia y restauración | Simulacro con 301.761 reservas: sumas y recuentos idénticos; prueba de humo tras restaurar |
| Lectura de prompts por un rol solo-lectura | No hay rol de solo lectura del sistema: se crea como rol propio con `analytics.read` |

Ningún hallazgo crítico o alto queda abierto en el código. No se ha inspeccionado la configuración real de producción: secretos, cortafuegos y límites delante de la API.

## Fase 8 — Aceptación de la interfaz: **parcial**

- **Hecho en navegador real** (dev, `http://localhost:4420`, parada de emergencia activa): matriz de roles de administrador de workspace, editor, lector y anónimo.
  Las páginas SEO de cliente cargan sin errores de consola, el lector no ve botones de escritura y ninguna respuesta lleva importes. Capturas: [research-customer.png](SEO-V2-07/research-customer.png), [reader.png](SEO-V2-07/reader.png), [unauthorized.png](SEO-V2-07/unauthorized.png).
- **Hecho en navegador real como administrador de plataforma** (2026-12-01, con la cuenta QA que dio el responsable, sin llamar a ningún proveedor):
  - Activación y salud: etapa 1 con el workspace QA y vuelta a 0; base de datos y auditoría `seo.rollout.updated` correctas.
  - Parada de emergencia activada y levantada; modo de proveedores a *disabled* y de vuelta; límite mensual de plataforma 25 → 26 → 25. Todo persiste y queda auditado.
  - Rentabilidad, Proveedores y Activación a 1440 y 390 px: sin desbordes ni errores de consola.
  - `e2e/specs/seo-operations.spec.ts`: 9 de 9.
  - Estado final igual al inicial; la reserva existente no cambió. Capturas: [rollout-desktop.png](SEO-V2-07/rollout-desktop.png), [rollout-mobile.png](SEO-V2-07/rollout-mobile.png), [economics.png](SEO-V2-07/economics.png), [providers.png](SEO-V2-07/providers.png).
  - Nota: guardar la etapa 0 desde la interfaz deja `{"stage":0,…}` en vez de NULL; ambos significan cerrado.
- Pausar, reanudar y cancelar desde la pantalla: con prueba de backend y en SEO-V2-06; no repetido aquí.

## Fase 9 — Despliegue gradual

| Etapa | Implementado |
|---|---|
| 0 Cerrado | Predeterminado sin fila o con valor ilegible |
| 1 Interno | Lista de workspaces |
| 2 Piloto | Lista, límite mensual propio obligatorio y derechos comerciales |
| 3 Ampliación | Lista y porcentaje estable (subirlo solo añade) |
| 4 General | Todos, con derechos comerciales |

Además:

- **Controles**: interruptor general, parada, interruptor por proveedor y retenciones de investigación.
- **Comprobaciones**: `npm run seo:smoke` (migraciones, secretos, salud) y salud con alertas.
- **Vuelta atrás**: en el [runbook](../operations-runbook.md), con la regla de no volver nunca a una versión anterior a SEO-V2-02, ni anterior a SEO-V2-05 con claves de Tavily o Firecrawl. **Al desplegar, el descubrimiento de noticias y fuentes deja de comprar hasta abrir la etapa 1 para esos workspaces.**

## Fase 10 — Documentación

- Nuevo: [operations-runbook.md](../operations-runbook.md) (sin saldo, costes al alza, asignación agotada, cambio de precio, caída, Search Console desconectado, inventario insuficiente, etapas, despliegue, vuelta atrás, copias, API).
- Actualizados:
  - [architecture.md](../architecture.md): activación, salud y escala.
  - [cost-model.md](../cost-model.md): límites, validación, asignaciones, calidad frente a coste.
  - [provider-capabilities.md](../provider-capabilities.md): estado en vivo y matriz.
  - [data-governance.md](../data-governance.md).
  - [production-readiness.md](../production-readiness.md): las diez puertas.

## Matriz de capacidades

| | DataForSEO | AnyAPI |
|---|---|---|
| Seis capacidades | Sí (`serp_organic` histórico, sin precio máximo: no se compra) | Sí (SERP en vivo, 6 de 10 enlaces ocultos; YouTube sin mercado) |
| Verificado en vivo por el camino nuevo | Solo la cuenta | Seis operaciones en es-ES |
| Exactitud comparada | No | No |
| Precio frente al otro | 20–32 % más barato en palabras clave | Más barato en YouTube y SERP |
| Uso comercial | Sin establecer | Permitido |
| Almacenamiento y origen | Sin establecer | Sin establecer |
| Automatización | Abierta dentro de la etapa | Bloqueada en código |

## Puertas finales

| Puerta | Estado |
|---|---|
| 1 Proveedores | Bloqueada |
| 2 Control de costes | Cumplida |
| 3 Calidad de datos | Cumplida (sin cifras inventadas ni fuentes mal atribuidas; exactitud de proveedores sin validar) |
| 4 Investigación | Cumplida en pruebas, nunca con un proveedor de pago |
| 5 Integración editorial | Cumplida |
| 6 Administración | Cumplida por API y pruebas; navegador de plataforma pendiente |
| 7 Seguridad | Cumplida en código |
| 8 Economía | Cumplida (precios reales de AnyAPI) |
| 9 Operaciones | Cumplida en desarrollo |
| 10 Activación | Bloqueada |

## Para llegar a GO

Pasos del responsable, todos externos al código:

1. ~~Validación real de AnyAPI~~: hecha el 2026-12-01 (0,53 USD de 2 autorizados).
2. Registrar en Studio la aprobación de AnyAPI con dos administradores (el responsable ya la ha dado).
3. ~~Configurar `GOOGLE_CLIENT_SECRET`~~: sustituido por la cuenta de servicio de cada sitio, conectada desde Studio (sin secreto en el servidor ni verificación de la app).
4. Autorizar el despliegue.

Después:

1. Etapa 1 en GuíaTV y Tecnoria.
2. Comparativa real y dos semanas con datos reales.
3. Etapa 2 si se cumplen los objetivos.

No hace falta ningún hito de ingeniería más.

## Archivos y migraciones

- **Migración** `20261125230000_seo_rollout`, aditiva: columna `seo_control_settings.rollout` y dos índices.
- **Nuevos**:
  - `src/infrastructure/seo/rollout.ts`
  - `src/studio/seo-health.ts`
  - `scripts/seo-smoke.ts`, `scripts/seo-economics-sim.ts`, `scripts/seo-scale-sim.ts`
  - `tests/seo-production.test.ts`, `tests/seo-kill-worker.ts`
  - componente `admin-seo/seo-rollout`
  - el runbook
  - `SEO-V2-07/economics.json` y `SEO-V2-07/scale.json`
- **Modificados**:
  - gobernador, control, investigación, operaciones, vista de workspace, rutas SEO y de administración
  - adaptadores de DataForSEO y AnyAPI, lectura protegida, utilidades de entorno y cifrado
  - autenticación de administración, publicación y rutas
  - economía, etiquetas y servicio de Studio, página de investigación, spec e2e, `seo-policy.test.ts`, `package.json` y documentación

## Pruebas

| Comprobación | Resultado |
|---|---|
| Suite de backend, en serie, aislada (base, Redis y salida propios, sin claves) | 808 de 808 en 96 archivos |
| `seo-production` | 32 de 32 |
| `seo-research` y `seo-operations` tras las últimas correcciones | 11 de 11 y 19 de 19 |
| Karma de Studio | 88 de 88 |
| `migrate diff` y `migrate deploy` en base vacía | Sin diferencias; 49 migraciones |
| Build de producción de Studio | Correcto (avisos de tamaño de CSS ya existentes) |
| Restauración y prueba de humo | Idénticas; humo 0 en etapa 0 y 1 con un fallo crítico |

Incidencias:

- Docker se reinició durante la suite. Los 16 archivos afectados se repitieron enteros.
- Unas filas de contadores de la simulación ensuciaron una prueba en la base aislada; se borraron.

## Peticiones y gasto

- A proveedores: **2 lecturas de saldo gratuitas** (DataForSEO y AnyAPI). Ninguna petición de pago.
- A modelos de IA: ninguna.
- **Gasto: 0 USD.**
- La base de desarrollo terminó como empezó: 1 reserva, parada de emergencia desactivada, etapa nula (cerrada fuera de las pruebas).
- Usuarios de prueba `qa07-` borrados. Ahora existe una fila de control que antes no había: modo `dataforseo_only` sin etapa.

## Git

Rama `feat/seo-v2-07-final-acceptance`, un commit con este informe. Sin subir ni fusionar: ni SEO-V2-06 ni este están en `main`. Los cambios de `dist/` y `.playwright-mcp/` son anteriores y no se incluyen.

No se hizo revisión independiente adversaria, por indicación del responsable. La verificación de seguridad acotada de la Fase 7 sí se hizo.
