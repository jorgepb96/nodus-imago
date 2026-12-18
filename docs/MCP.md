# Servidor MCP de Nodus Imago

Imago puede abrir un servidor [Model Context Protocol](https://modelcontextprotocol.io) local para que un asistente de IA (Claude Desktop, Claude Code, Cursor, ChatGPT mediante un túnel…) consulte y, si el usuario lo permite, modifique sus bases de datos.

## Origen: cómo lo hace Nodus Research

El diseño sigue el de Nodus (`electron/mcp/server.ts`, `tools.ts`, `McpConnectionModal.tsx`):

- **Transporte** Streamable HTTP del SDK oficial (`@modelcontextprotocol/sdk` 1.29.0), escuchando solo en `127.0.0.1`.
- **Autenticación** con un token bearer aleatorio de 32 bytes, comparado en tiempo constante.
- **Protección DNS-rebinding**: se rechaza cualquier `Host` que no sea `127.0.0.1`/`localhost` con el puerto y cualquier `Origin` de navegador ajeno.
- **Sesiones** en memoria, una por cliente; una sesión desconocida responde 404 para que el cliente se reinicialice solo; las inactivas más de 30 min se cierran.
- **Herramientas** con anotaciones `readOnlyHint`/`destructiveHint` y errores legibles para el modelo.
- **Ajustes**: activar/desactivar, puerto, token visible y regenerable, instrucciones por cliente.

Diferencias deliberadas en Imago:

| | Nodus | Imago |
|---|---|---|
| Permisos | Escritura limitada, siempre activa con el servidor | **Solo lectura por defecto**; escritura completa solo tras un modal de confirmación |
| Dónde viven ajustes y token | Base de datos de la bóveda | `userData/mcp.json` (0600), fuera de la colección: las copias de seguridad nunca llevan el token |
| Puerto ocupado | Cae a un puerto aleatorio | Informa del error (el cliente tiene la URL fija) |
| Túnel de ChatGPT | Cliente oficial de OpenAI integrado | Igual, y además instala `cloudflared` y su manifiesto (incluidos en el paquete desde tunnel-client 0.0.21) y desactiva el descubrimiento OAuth (`MCP_OAUTH_DISCOVERY=disabled`) |
| Puerto por defecto | 4319 | 4329 (pueden convivir) |

## Arquitectura

```
Cliente MCP ──HTTP 127.0.0.1:4329/mcp──▶ McpHost (proceso principal)
                                           │  registerImagoTools(ctx)
                                           ▼
                                  ctx.call(comando, entrada)
                                           │  validateCommand (mismos esquemas que la ventana)
                                           ▼
                                  Worker → Service.run → Repository (historial, reglas)
```

- `shared/mcp.ts` — tipos (`McpConfig`, `McpStatus`), valores por defecto y la conversión pura entre celdas de Imago y valores legibles (`mcpCellValue`, `mcpEncodeValue`, `mcpFilterValue`, `mcpMissingOptions`).
- `electron/mcp/tools.ts` — el catálogo de herramientas. No conoce Electron: recibe `call`, `access`, `changed`, `calc` y `desktop`, así que los tests lo usan con un `Service` real.
- `electron/mcp/kit.ts` — lo que comparten todos los grupos de herramientas: contexto, respuestas, errores y búsquedas por nombre. Cada grupo vive en su archivo: `documents.ts`, `images.ts`, `transfer.ts` (importar y exportar), `research.ts`, `heritage.ts`, `visualTags.ts` y `studio.ts` (mesas, «Antes y ahora», automatizaciones, propuestas de IA).
- `electron/mcp/files.ts` — comprueba las rutas que da el cliente: completas, existentes, de un formato admitido (también detrás de un enlace simbólico) y, al exportar, nunca sobre un archivo que ya existe.
- `electron/mcp/server.ts` — `McpHost`: ciclo de vida serializado, ajustes, token, sesiones, actividad.
- `electron/main.ts` — crea el host, enruta `mcpStatus`, `mcpConfigure` y `mcpRegenerateToken` desde la ventana (solo desde el marco principal de confianza) y avisa a la ventana con `imago:changed` (`data` tras una escritura, `mcp` para el panel).
- `MCP_DESKTOP_COMMANDS` (`kit.ts`) — la lista cerrada de comandos del proceso principal que usan las herramientas (autoridades, catálogos de modelos, restauración, etiquetas visuales y láminas en PDF). Ninguno toca claves, ajustes ni copias.
- `electron/service.ts` — `_mcpImage` y `_mcpVersion` (una imagen o una versión suya, en JPEG), `_mcpDocuments` (los documentos y su estado) y `_mcpImageOwner`; los comandos con `_` nunca son accesibles desde la ventana.
- `src/components/McpSettings.tsx` — Ajustes → Servidor MCP.

Cada herramienta de escritura usa los mismos comandos que la interfaz, de modo que respeta sus reglas (opciones válidas, relaciones compatibles, tipos calculados de solo lectura…) y su historial: `imago_undo` o el botón Deshacer revierten los cambios en celdas, registros y opciones.

## Permisos

1. **Apagado** (por defecto): no hay ningún puerto abierto.
2. **Solo lectura** (por defecto al activarlo): herramientas de lectura.
3. **Lectura y escritura**: el usuario elige la opción y confirma en un modal que enumera lo que el cliente podrá hacer y qué no se puede deshacer; el botón queda desactivado hasta marcar «Entiendo los riesgos». Incluye añadir archivos de este ordenador por su ruta (y leer después su contenido) y crear archivos de exportación.
4. **Administrador**: el usuario escribe un código que muestra Imago. Permite lo que cambia el funcionamiento de Imago, encola trabajo o puede usar una API de pago. Sus herramientas aparecen siempre en la lista, marcadas `[Administrator]`, y se niegan a ejecutarse en los otros modos.

Defensa en profundidad: las herramientas de escritura solo se registran cuando la sesión nace con escritura, y cada una vuelve a comprobar el permiso al ejecutarse. Cambiar el permiso o regenerar el token cierra todas las sesiones, y los clientes vuelven a pedir la lista de herramientas. El cliente MCP no tiene ninguna herramienta para ver o cambiar claves de API, cambiar los permisos del propio servidor ni restaurar copias de seguridad; los modelos solo se eligen en modo administrador.

## Herramientas

Lectura (siempre):

| Herramienta | Qué hace |
|---|---|
| `imago_get_overview` | Versión, tamaño de la colección, cobertura del índice, permiso actual, tipos de propiedad y formato de valores |
| `imago_list_databases` | Todas las bases con id, id corto, tipo, registros y propiedades |
| `imago_get_database` | Propiedades: tipo, opciones, configuración, si se pueden escribir y operadores de filtro; y `suggestedGroupProperty`, la propiedad que reúne los registros en unidades mayores, si se detecta |
| `imago_query_records` | Registros con todas sus celdas como valores legibles; filtros, orden, búsqueda literal/semántica/híbrida, selección de propiedades, paginación |
| `imago_get_record` | Un registro completo: propiedades, imágenes, anotaciones y registros vinculados |
| `imago_search` | Búsqueda entre bases (literal, semántica con embeddings de texto e imagen, híbrida) con aviso cuando no hay nada indexado |
| `imago_find_similar_images` | Registros con imágenes parecidas, o un detalle (región) dentro de otras imágenes |
| `imago_get_image` | Las fotos (por imagen o por registro) como contenido de imagen para que el modelo las analice |
| `imago_summarize_property` | Suma, media, mediana, mínimo, máximo, únicos, vacíos, fechas… sobre los registros filtrados |
| `imago_compute_statistic` | Frecuencias, tablas cruzadas (recuentos, porcentajes, residuos), coocurrencias, tendencias y distribuciones; también por grupo (`groupProperty`) y sobre una vista guardada (`view`) |
| `imago_count_values` | Todos los valores distintos de una propiedad con su recuento |
| `imago_timeline` | Registros por año |
| `imago_run_calculation` | JavaScript arbitrario sobre todos los registros en el proceso aislado del chat (sin ficheros, red ni módulos; 15 s) |
| `imago_measure_agreement`, `imago_cooccurrence_network`, `imago_circulation_summary` | Concordancia entre codificadores, red de coocurrencias y circulación de las fotografías |
| `imago_list_saved` | Vistas, estadísticas y experimentos guardados |
| `imago_list_jobs` | Cola de tareas: importaciones, documentos, indexación, análisis, escalado… |
| `imago_list_documents` | Documentos adjuntos, con sus páginas y el estado de su conversión |
| `imago_search_documents` | Busca dentro de los documentos y devuelve pasajes con sus páginas, para citarlos |
| `imago_read_document` | El texto de un documento, por páginas o por pasajes |
| `imago_list_image_versions` | Versiones hechas de una imagen; con `versionId`, la muestra |
| `imago_get_visual_tags` | Regiones etiquetadas, diccionario y sugerencias pendientes |
| `imago_find_duplicate_values` | Valores escritos de varias maneras |
| `imago_search_authority`, `imago_get_authority_links` | Buscar en Wikidata o Iconclass, y los valores ya enlazados |
| `imago_get_heritage` | Elementos de patrimonio: tipología, lugar, conjunto y propuestas |
| `imago_list_boards`, `imago_list_then_now`, `imago_list_automations`, `imago_list_ai_proposals` | Mesas de comparación, «Antes y ahora», automatizaciones y propuestas de IA por revisar |

Escritura (solo con permiso):

| Herramienta | Qué hace |
|---|---|
| `imago_create_database`, `imago_update_database`, `imago_delete_database` | Crear (con plantilla), renombrar/icono/tipo, eliminar (exige repetir el nombre) |
| `imago_add_property` | Propiedad de cualquier tipo, con opciones, relación (bidireccional), rollup o configuración libre |
| `imago_update_property` | Renombrar, configurar, añadir/renombrar/quitar opciones |
| `imago_delete_property`, `imago_reorder_properties` | Eliminar, reordenar |
| `imago_create_records`, `imago_update_records`, `imago_delete_records` | Registros con valores por nombre de propiedad; crea las opciones que falten |
| `imago_create_view`, `imago_update_view`, `imago_delete_view` | Vistas guardadas |
| `imago_import_images` | Importa ficheros o carpetas de imágenes como tarea en segundo plano, a un registro (`recordId`), por nombre de archivo o en registros nuevos |
| `imago_add_documents` | Adjunta documentos (PDF, EPUB, DOCX, HTML, TXT, Markdown) a un registro o crea uno por archivo; su conversión a texto entra en la cola |
| `imago_convert_document`, `imago_delete_document` | Volver a convertir o quitar un documento |
| `imago_edit_image`, `imago_move_images`, `imago_delete_images`, `imago_delete_image_version` | Girar, reflejar, recortar, hacer principal, mover y quitar imágenes y versiones |
| `imago_import_data` | CSV (con vista previa), Notion, Nodus, Tropy y manifiestos IIIF |
| `imago_export_data` | Registros (CSV, JSON, XLSX), anotaciones W3C, láminas en PDF, concordancia, versiones y «Antes y ahora», siempre en un archivo nuevo |
| `imago_merge_values` | Unifica valores escritos de varias maneras |
| `imago_save_decisions` | Decisiones metodológicas: añadir o sustituir |
| `imago_save_statistic`, `imago_save_agreement`, `imago_delete_saved_analysis` | Guardar y eliminar estadísticas y experimentos |
| `imago_save_visual_tag`, `imago_delete_visual_tag`, `imago_review_visual_tags`, `imago_choose_tag_dictionary` | Etiquetas visuales: dibujar, revisar y elegir el diccionario |
| `imago_set_authority_links`, `imago_save_heritage`, `imago_review_heritage` | Enlaces a autoridades y elementos de patrimonio |
| `imago_save_board`, `imago_delete_board`, `imago_save_then_now`, `imago_delete_then_now` | Mesas y composiciones «Antes y ahora» |
| `imago_review_ai_proposals` | Aceptar o rechazar propuestas de IA |
| `imago_annotate_image`, `imago_delete_annotation` | Regiones con nota y etiquetas |
| `imago_set_link_details` | Página, figura o lámina, pie de foto y nota de un vínculo entre dos registros (una foto en la página 12 de un libro) |
| `imago_undo`, `imago_redo` | Deshacer y rehacer |

Administrador (siempre visibles; solo funcionan en ese modo):

| Herramienta | Qué hace |
|---|---|
| `imago_convert_property` | Cambiar el tipo de una propiedad (con vista previa) |
| `imago_manage_jobs` | Pausar, reanudar, cancelar o limpiar tareas |
| `imago_queue_indexing` | Encolar la indexación de imágenes, textos y documentos |
| `imago_run_ai_properties` | Encolar la IA de Imago para rellenar propiedades de IA |
| `imago_queue_visual_tags` | Encolar sugerencias de etiquetas visuales |
| `imago_queue_upscale` | Encolar el escalado de imágenes, con el límite de precio del usuario |
| `imago_queue_heritage_search` | Encolar la identificación de elementos de patrimonio |
| `imago_prepare_variants` | Encolar el análisis de versiones de una misma fotografía |
| `imago_restore_image` | Restaurar, reparar o colorear una imagen; la versión se guarda junto al original |
| `imago_save_automation`, `imago_run_automation`, `imago_delete_automation` | Automatizaciones |
| `imago_list_ai_providers`, `imago_list_provider_models`, `imago_list_favorite_models`, `imago_list_image_models`, `imago_choose_model` | Proveedores y modelos (nunca las claves) |

### Valores

Lectura y escritura usan el mismo formato: etiquetas de opción (no ids), números, booleanos, fechas `AAAA-MM-DD` o `{start,end,includeTime}`, fechas históricas como texto («c. 1930», «s. XIX») o `{text,start,end,certainty}`, personas como nombres, ubicaciones como `{name,address,latitude,longitude}`, relaciones como ids de registro (al escribir también títulos exactos; `imago_get_record` añade el título de cada registro enlazado y lo que guarda su vínculo) imágenes como `{imageId,fileName}` y documentos como `{documentId,fileName,state,pages}`. Bases y propiedades se nombran por id o por nombre exacto.

### Estadísticas por registro y por grupo

Por defecto cada registro pesa lo mismo, así que un grupo con 400 registros pesa más que uno con 10. `imago_compute_statistic` acepta dos parámetros opcionales más:

- `groupProperty` (id o nombre exacto): la propiedad que reúne los registros en grupos. Admite `relation`, `select`, `status`, `person`, `multi_select` y `text`. `imago_get_database` propone una en `suggestedGroupProperty`: primero una relación con una base de tipo Fuentes, después otra relación y, si no hay, una propiedad con nombre de obra. Solo la propone si reúne de verdad los registros (hay menos grupos que registros). Con `saved`, sustituye la agrupación guardada.
- `view` (id o nombre exacto): calcula sobre los registros de una vista guardada. Se resuelve y se combina con `filters` igual que en `imago_query_records`.

Sin `groupProperty`, la respuesta es la de siempre. Con ella se añaden `grouping` (`property`, `groups`, `ungrouped`, `multi`), las medidas por grupo y `measures`, con la definición de cada una. Las proporciones van de 0 a 1.

| Medida | Qué es | Cuándo usarla |
|---|---|---|
| `share` | Registros con el valor / registros analizados | Cuánto pesa en el conjunto del material |
| `groupShare` | Grupos con algún registro que tiene el valor / grupos analizados | Si está extendido: en cuántos grupos aparece, aunque sea una vez |
| `groupMean` | En cada grupo, registros con el valor / todos sus registros; después, la media entre todos los grupos (0 donde no aparece) | Cuánto ocupa en un grupo cuando todos pesan igual |

`groupShare` y `groupMean` no son intercambiables. Ejemplo: el grupo A tiene 10 registros (9 X y 1 Y) y el B tiene 2 (los dos Y). Y tiene `share` 0,25, `groupShare` 1 y `groupMean` 0,55.

Según el tipo:

- **crosstab**: `weighted` es la tabla en la que cada registro pesa 1/n, siendo n los registros de su grupo con valor en las dos propiedades. Da `rowShares`, `groupCounts` y `cramersV`. No da p ni χ², que no serían válidos. La p por registros supone independencia, y los registros de un mismo grupo no son independientes.
- **trend**: `groupTotals` por periodo y, en cada serie, `shares`, `groupCounts`, `groupShares` y `groupMeans` entre los grupos presentes en ese periodo (`null` si no hay ninguno).
- **cooccurrence**: `groups` en cada par, y `groupMatrix`.
- **numeric**: `byGroup` con los grupos con valor y la media y la mediana de las medias por grupo.

Los registros sin grupo (`ungrouped`) solo quedan fuera de las medidas por grupo. Un registro con varios grupos cuenta entero en cada uno (`multi`). Las relaciones se agrupan por el registro enlazado y las selecciones por la opción, nunca por el texto. Las etiquetas visuales contadas por apariciones no se pueden agrupar: devuelven un error. Si la propiedad de agrupación de una estadística guardada se ha borrado o ha cambiado a un tipo que no agrupa, se calcula por registros y la respuesta lleva `groupingLost` y `warning`.

## ChatGPT: túnel seguro de OpenAI

ChatGPT no puede llegar a `127.0.0.1`, y el servidor no se publica en Internet. Como en Nodus, Imago usa el **Secure MCP Tunnel** de OpenAI (`electron/mcp/tunnel.ts`, `shared/mcpTunnel.ts`, `src/components/McpTunnelPanel.tsx`):

1. El usuario crea un túnel en platform.openai.com (ID `tunnel_` + 32 hex) y una clave de ejecución con permisos *Tunnels Read + Use*, y las pega en Ajustes → Servidor MCP → ChatGPT.
2. Imago guarda la clave en el almacén cifrado del sistema (`secrets/`, nunca sin cifrar ni en copias de seguridad) y el ID en `userData/mcp-tunnel/config.json` (0600).
3. Pide la última publicación de `github.com/openai/tunnel-client`, elige el zip de la plataforma, comprueba que viene de esa publicación, su tamaño y su SHA-256 (del `digest` de GitHub o de `SHA256SUMS.txt`) y solo entonces instala los archivos de la raíz del zip en `mcp-tunnel/runtime/<versión>/`.
4. Ejecuta `tunnel-client doctor` y luego `tunnel-client run`, con todas las credenciales en variables de entorno (nunca en la línea de órdenes): la clave, el ID, la URL real del servidor local y la cabecera `Authorization: Bearer <token>`. El cliente solo abre conexiones salientes hacia OpenAI.
5. Espera a `/readyz` en su puerto de salud local y muestra los pasos para añadir Imago como complemento en ChatGPT (Túnel, sin autenticación).

El túnel sigue al servidor: se apaga con él, se reinicia al cambiar el puerto o el token, vuelve a conectarse al abrir Imago si el usuario no lo desconectó, y «Borrar conexión guardada» elimina ID y clave. ChatGPT tiene **los mismos permisos** elegidos para el servidor (solo lectura por defecto). Los errores se clasifican (clave rechazada, permisos, túnel inexistente, red, integridad…) y su detalle técnico se muestra sin claves ni tokens.

## Conectar un cliente

- **Claude Desktop**: el panel genera la entrada de `claude_desktop_config.json` con el puente `mcp-remote`.
- **Claude Code**: `claude mcp add --transport http nodus-imago http://127.0.0.1:4329/mcp --header "Authorization: Bearer <token>"`.
- **ChatGPT**: pestaña ChatGPT, mediante el túnel seguro de OpenAI (arriba).
- **Otros**: Streamable HTTP con la URL y la cabecera `Authorization: Bearer <token>`.

## Pruebas

- `tests/mcp.test.ts` — conversión de valores; servidor real en un puerto libre con un cliente MCP real del SDK sobre una colección temporal: autenticación, Host/Origin, permisos, lista de herramientas por permiso, todas las herramientas de lectura y escritura, imágenes, estadísticas, cálculo aislado, deshacer y cierre de sesiones al cambiar permisos.
- `tests/mcpTunnel.test.ts` — validación de IDs, nombres de paquete, clasificación de errores y diagnósticos sin secretos; y el ciclo completo contra un GitHub simulado con un `tunnel-client` falso que llama de verdad al servidor MCP con el token recibido: descarga y verificación, `doctor`, `run`, credenciales fuera de argv y del estado, reinicio con un token nuevo, caída del cliente, desconexión, apagado del servidor, olvido, clave rechazada, descarga manipulada, URL no oficial, sin red y sistema no soportado.
- `scripts/mcp-e2e.mjs` — la aplicación empaquetada con un `userData` temporal: activar el servidor, conceder escritura con el modal, y un cliente MCP que lee y escribe mientras la ventana refleja los cambios.
