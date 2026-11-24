# SPEC.md --- Adaptive AutoMix para reproductor Subsonic

**Estado:** Propuesta / especificación inicial\
**Versión:** 0.1\
**Fecha:** 2026-11-21\
**Plataformas objetivo:** Web, Android y escritorio\
**Prioridad arquitectónica:** Offline-first, procesamiento local y bajo
consumo de recursos

------------------------------------------------------------------------

## 1. Resumen del proyecto

Construir un reproductor musical propio, compatible con servidores
Subsonic/OpenSubsonic, que incorpore un motor de mezcla automática
inteligente llamado provisionalmente **Adaptive AutoMix**.

El usuario debe poder pulsar Play y escuchar su biblioteca con
transiciones musicales automáticas, sin tener que operar un mixer
manualmente.

El motor debe intentar realizar una transición tipo DJ cuando las
canciones sean compatibles. Si no encuentra una mezcla musicalmente
razonable, debe recurrir automáticamente a un crossfade inteligente y
natural.

La experiencia debe funcionar con canciones descargadas y seguir
operativa sin conexión a Internet. El servidor Subsonic será
principalmente proveedor de biblioteca y archivos; el análisis musical,
la planificación de transiciones y la mezcla se ejecutarán localmente en
el dispositivo.

### Principio de diseño

> La música no debe detenerse para que la tecnología pueda pensar.

### Objetivo de experiencia

1.  El usuario descarga canciones desde su servidor Subsonic.
2.  Durante el proceso de descarga, cada archivo se verifica y se
    analiza.
3.  El análisis queda guardado localmente.
4.  Cuando el usuario reproduce música, el motor ya conoce las
    características musicales de las pistas preparadas.
5.  Antes de que termine la canción actual, el motor prepara la
    siguiente transición.
6.  Adaptive AutoMix decide entre mezcla tipo DJ o Smart Crossfade.
7.  La reproducción continúa sin intervención del usuario.

------------------------------------------------------------------------

## 2. Objetivos

### 2.1 Objetivos funcionales

-   Integrar una biblioteca Subsonic/OpenSubsonic.
-   Descargar canciones para reproducción offline.
-   Analizar las canciones durante el flujo de descarga.
-   Guardar de forma persistente los resultados del análisis.
-   Reutilizar análisis existentes sin repetir trabajo innecesario.
-   Reproducir dos pistas simultáneamente para realizar transiciones.
-   Aplicar beatmatching y sincronización de compases cuando sea viable.
-   Aplicar ajustes de tempo sin alterar perceptiblemente el tono.
-   Realizar intercambio progresivo de graves (bass swap) cuando
    corresponda.
-   Usar Smart Crossfade como alternativa cuando una mezcla DJ no sea
    apropiada.
-   Preparar transiciones antes de que termine la pista actual.
-   Recuperar descargas y análisis interrumpidos.
-   Mantener cola, preferencias y biblioteca offline.
-   Ofrecer controles de usuario para activar/desactivar AutoMix y
    elegir su personalidad.

### 2.2 Objetivos no funcionales

-   No requerir conexión permanente a Internet.
-   No trasladar análisis ni mezcla al servidor Subsonic.
-   Minimizar CPU, RAM, batería y almacenamiento adicional.
-   Evitar cortes, clics, silencios accidentales y clipping.
-   Mantener una separación clara entre interfaz, biblioteca, análisis,
    planificación y reproducción.
-   Compartir la mayor cantidad posible de lógica entre plataformas.
-   Mantener la aplicación utilizable aunque el análisis de una pista
    falle.

------------------------------------------------------------------------

## 3. Fuera de alcance para la primera versión

No son requisitos iniciales:

-   Streaming de audio mezclado desde el servidor.
-   Mezcla colaborativa entre varios usuarios.
-   Un mixer DJ manual completo con jog wheels, cue y grabación.
-   Procesamiento de toda la biblioteca en el servidor.
-   Dependencia de servicios externos de reconocimiento musical.
-   Garantizar compatibilidad con todos los formatos de audio antes de
    definir una matriz de formatos.
-   Igualar las capacidades de una estación DJ profesional.

La primera versión debe priorizar reproducción local estable y
transiciones automáticas.

------------------------------------------------------------------------

## 4. Plataformas y arquitectura general

### 4.1 Enfoque

El reproductor tendrá una interfaz web desarrollada con React y
TypeScript. El motor de audio y sus adaptadores podrán variar por
plataforma.

Arquitectura propuesta:

``` text
React + TypeScript UI
        |
Playback Controller
        |
Adaptive AutoMix Core
   |        |         |
Analyzer  Planner   Transition DSP
   |        |         |
Local Analysis Database
        |
Local Music Storage
        |
Subsonic / OpenSubsonic Adapter
```

El servidor Subsonic proporciona biblioteca, metadatos y archivos. El
dispositivo realiza el trabajo musical.

### 4.2 Componentes

  -----------------------------------------------------------------------
  Componente                          Responsabilidad
  ----------------------------------- -----------------------------------
  Frontend React                      Biblioteca, búsqueda, cola,
                                      controles y visualización

  Subsonic Adapter                    Autenticación, catálogo, streaming
                                      y descargas

  Download Manager                    Descargas, reintentos, verificación
                                      y estados

  Local Music Manager                 Archivos disponibles y metadatos
                                      locales

  Analyzer                            BPM, tonalidad, beats, estructura y
                                      características

  Analysis Store                      Persistencia de resultados

  Transition Planner                  Selección de estrategia y puntos de
                                      mezcla

  Audio Renderer                      Decodificación, mezcla, DSP y
                                      salida

  Playback Controller                 Cola, decks, precarga y continuidad

  Platform Adapter                    Integración de audio y segundo
                                      plano según plataforma
  -----------------------------------------------------------------------

### 4.3 Tecnologías candidatas

Estas son opciones de diseño que deben validarse mediante prototipos:

  Área                             Tecnología candidata
  -------------------------------- -----------------------------------
  Interfaz                         React + TypeScript
  Audio web                        Web Audio API
  Procesamiento web                AudioWorklet
  Algoritmos compartidos           Rust y WebAssembly
  Persistencia web                 IndexedDB
  Archivos web                     OPFS cuando esté disponible
  Caché de aplicación              Service Worker
  Persistencia nativa              SQLite
  Integración Android              Capacitor y plugin nativo
  Audio Android en segundo plano   Servicio nativo de reproducción
  Salida desktop                   Adaptador nativo según plataforma

**Nota:** WebAssembly no proporciona por sí solo acceso universal a los
dispositivos de audio. La salida y el ciclo de vida del audio deben
resolverse con adaptadores específicos de plataforma.

------------------------------------------------------------------------

## 5. Flujo de descarga y análisis musical

### 5.1 Requisito principal

Las canciones descargadas deben quedar analizadas y listas para Adaptive
AutoMix antes de que el usuario las considere completamente preparadas.

La descarga puede tardar más porque incluye análisis local. El usuario
debe poder ver el progreso y conocer si una pista está lista para
AutoMix.

### 5.2 Pipeline

``` text
QUEUED
  |
DOWNLOADING
  |
VERIFYING
  |
COMMITTING_FILE
  |
ANALYZING_BASIC
  |
ANALYZING_DEEP
  |
SAVING_ANALYSIS
  |
READY_FOR_ADAPTIVE
```

Estados alternativos:

-   `DOWNLOAD_FAILED`
-   `VERIFY_FAILED`
-   `ANALYSIS_BASIC_FAILED`
-   `ANALYSIS_DEEP_FAILED`
-   `READY_FOR_CROSSFADE`
-   `PAUSED`
-   `CANCELLED`

### 5.3 Reglas de descarga

1.  Descargar a un archivo temporal.
2.  No analizar el archivo mientras todavía se está escribiendo.
3.  Verificar que la descarga terminó correctamente.
4.  Validar tamaño, formato y legibilidad.
5.  Calcular una huella del contenido o identificador de versión.
6.  Mover el archivo a su ubicación definitiva.
7.  Ejecutar el análisis básico.
8.  Ejecutar el análisis profundo.
9.  Guardar resultados y versión del analizador.
10. Marcar la canción como preparada.

Si el análisis profundo falla, la canción debe seguir disponible para
reproducción mediante Smart Crossfade convencional.

Si falla el análisis básico, la canción debe seguir siendo reproducible
con crossfade simple o reproducción normal.

### 5.4 Reanudación

-   Una descarga interrumpida debe poder reanudarse cuando el servidor
    lo permita.
-   Un análisis interrumpido debe poder continuar o reiniciarse sin
    corromper el archivo.
-   El estado de cada tarea debe persistir.
-   No se debe marcar una canción como preparada antes de guardar
    correctamente su análisis.

### 5.5 Análisis durante la descarga

El comportamiento por defecto es analizar después de completar y
verificar el archivo. No se analizarán bytes incompletos como si fueran
una pista válida.

Como mejora futura, se podrá estudiar el análisis incremental por
bloques durante la descarga, siempre que no complique la recuperación ni
la integridad.

------------------------------------------------------------------------

## 6. Music Intelligence: análisis musical

### 6.1 Análisis básico obligatorio

-   Duración.
-   BPM estimado.
-   Confianza del BPM.
-   Beats y downbeats.
-   Tonalidad estimada.
-   Notación Camelot cuando sea posible.
-   Versión del analizador.

### 6.2 Análisis profundo recomendado

-   Intro y outro.
-   Frases musicales.
-   Energía a lo largo del tiempo.
-   Actividad vocal.
-   Actividad de graves.
-   Regiones con silencio o baja actividad.
-   Puntos candidatos de entrada y salida.
-   Confianza de cada característica.

### 6.3 Modos de análisis

**Quick Analysis**

Análisis de menor coste para obtener BPM, beats, downbeats y tonalidad.

**Deep Analysis**

Análisis adicional de estructura, energía, actividad vocal, graves y
puntos de transición.

El sistema debe poder utilizar una canción con análisis básico, aunque
el análisis profundo no haya terminado.

### 6.4 Versionado y validez

Cada análisis debe registrar:

-   Huella del archivo.
-   Tamaño del archivo.
-   Duración detectada.
-   Versión del analizador.
-   Fecha del análisis.
-   Estado y confianza de las características.

Si el archivo cambia o se reemplaza, el análisis anterior debe
invalidarse o marcarse para revisión.

No se debe confiar exclusivamente en el ID de Subsonic: el mismo ID
podría apuntar a un archivo diferente.

------------------------------------------------------------------------

## 7. Modelo de datos

Modelo conceptual de análisis:

``` ts
interface TrackAnalysis {
  trackId: string;
  audioFingerprint: string;
  duration: number;

  bpm: number | null;
  bpmConfidence: number;

  key: string | null;
  camelot: string | null;

  beats: number[];
  downbeats: number[];

  intro: [number, number] | null;
  outro: [number, number] | null;

  energy: number[];
  vocalActivity: number[];
  bassActivity: number[];

  analyzerVersion: number;
  basicStatus: "complete" | "failed";
  deepStatus: "complete" | "pending" | "failed";
}
```

Modelo conceptual de transición:

``` ts
interface TransitionPlan {
  fromTrack: string;
  toTrack: string;

  strategy: "beatmatched" | "smart-crossfade";

  startA: number;
  endA: number;

  startB: number;
  endB: number;

  stretchRatio: number;
  confidence: number;

  bassSwap: boolean;
  transitionStyle: string;
}
```

Estos contratos son iniciales. Deben ajustarse al motor elegido y a la
precisión real de los analizadores.

No es recomendable guardar arrays de beats o curvas de energía sin
límites. Se debe definir una representación compacta, por ejemplo
intervalos, puntos cuantizados o datos binarios versionados.

------------------------------------------------------------------------

## 8. Adaptive Transition Planner

### 8.1 Objetivo

Decidir automáticamente la estrategia de transición entre la pista
actual y la siguiente.

El motor tendrá dos estrategias principales:

1.  `BEATMATCHED`: mezcla tipo DJ.
2.  `SMART_CROSSFADE`: transición por curvas de volumen.

### 8.2 Evaluación de compatibilidad

El planner debe considerar:

-   Diferencia de BPM.
-   Posibilidad y coste del time-stretch.
-   Compatibilidad armónica.
-   Alineación de beats y downbeats.
-   Frases musicales.
-   Superposición de voces.
-   Actividad de graves.
-   Energía y estructura.
-   Confianza de los análisis.

No debe utilizar una única regla rígida para decidir si dos canciones
combinan.

### 8.3 Estrategia DJ

Cuando exista compatibilidad suficiente:

-   Seleccionar puntos de entrada y salida.
-   Alinear beats o downbeats.
-   Ajustar tempo dentro de límites configurables.
-   Preservar el tono mediante time-stretch.
-   Aplicar intercambio progresivo de graves cuando sea apropiado.
-   Automatizar ecualización y ganancias.
-   Evitar clipping y acumulación excesiva de energía.

### 8.4 Smart Crossfade

Cuando la mezcla DJ no sea apropiada:

-   Seleccionar una ventana de transición natural.
-   Utilizar curvas equal-power como punto de partida.
-   Evitar superposiciones vocales problemáticas cuando haya datos
    disponibles.
-   Ajustar duración según la estructura y el género cuando sea posible.
-   Mantener la reproducción aunque no haya análisis profundo.

### 8.5 Fallback

Si faltan datos, la confianza es baja o falla el procesamiento:

1.  Intentar Smart Crossfade.
2.  Si el crossfade no es posible, realizar un cambio normal de pista.
3.  No bloquear la cola ni la reproducción por un fallo del motor
    Adaptive.

### 8.6 Preparación anticipada

Mientras se reproduce la pista A:

-   Consultar el análisis de la pista B.
-   Generar el plan de transición.
-   Precargar o abrir la fuente de audio B.
-   Preparar decodificador y buffers.
-   Validar que el plan sigue siendo válido si cambia la cola.

La planificación no debe esperar hasta el último instante de la canción.

------------------------------------------------------------------------

## 9. Motor de reproducción y DSP

### 9.1 Dual Deck

El reproductor debe disponer de dos fuentes de audio simultáneas:

-   Deck A: pista actual.
-   Deck B: pista entrante.

El motor debe permitir precargar y decodificar la pista entrante antes
de iniciar la transición.

### 9.2 Procesamiento

Capacidades previstas:

-   Mezcla de dos fuentes.
-   Crossfade equal-power.
-   Ganancia por deck.
-   Limitación o protección contra clipping.
-   EQ de tres bandas o procesamiento equivalente.
-   Bass swap.
-   Time-stretch.
-   Sincronización de tempo.
-   Salida estéreo.

### 9.3 Audio en tiempo real

En web, evaluar AudioWorklet para el renderizado y procesamiento. Evitar
ejecutar procesamiento intensivo en el hilo principal de React.

El procesamiento debe trabajar por bloques y no requerir cargar la
canción completa en RAM.

### 9.4 Calidad y seguridad del audio

-   Evitar discontinuidades entre bloques.
-   Evitar cambios abruptos de ganancia.
-   Evitar clipping.
-   Mantener canales estéreo.
-   Manejar errores de decodificación.
-   Recuperarse de cambios de dispositivo de salida.
-   Evitar que una transición fallida silencie la reproducción.

### 9.5 Formatos

Definir una matriz explícita de formatos compatibles según navegador,
motor y plataforma. No asumir que todos los decodificadores web y
nativos admiten los mismos formatos.

------------------------------------------------------------------------

## 10. Offline-first

### 10.1 Requisitos

Una canción descargada debe poder reproducirse sin:

-   Conexión a Internet.
-   Acceso al servidor Subsonic.
-   Consultas remotas de análisis.
-   Servicios externos de reconocimiento.

### 10.2 Datos locales

Guardar localmente:

-   Archivo de audio.
-   Metadatos esenciales.
-   Huella del archivo.
-   Análisis básico y profundo.
-   Planes de transición reutilizables cuando corresponda.
-   Cola de reproducción.
-   Preferencias de AutoMix.
-   Estado de descargas y análisis.

### 10.3 Persistencia web

-   IndexedDB para datos estructurados.
-   OPFS cuando esté disponible y sea apropiado para archivos.
-   Service Worker para los recursos de la aplicación.
-   Manejo de cuotas, permisos y errores de almacenamiento.
-   No asumir que el almacenamiento del navegador es permanente: el
    sistema debe detectar y comunicar problemas de cuota o
    disponibilidad.

### 10.4 Persistencia nativa

En Android y escritorio, utilizar almacenamiento local nativo cuando sea
necesario para garantizar disponibilidad y controlar mejor el ciclo de
vida de los archivos.

### 10.5 Sincronización

Cuando vuelva la conexión:

-   Consultar cambios de biblioteca.
-   Detectar canciones nuevas o reemplazadas.
-   Descargar lo solicitado.
-   Conservar análisis válidos.
-   Reanalizar solamente archivos modificados o resultados incompatibles
    con la versión actual del analizador.

------------------------------------------------------------------------

## 11. Estrategia multiplataforma

### 11.1 Web / escritorio

Primera implementación:

-   React + TypeScript.
-   Web Audio API.
-   AudioWorklet.
-   WASM para algoritmos compatibles.
-   IndexedDB y OPFS.
-   Service Worker.

La reproducción offline depende de que los archivos estén descargados y
de las capacidades de almacenamiento del navegador.

### 11.2 Android

La interfaz web podrá empaquetarse con Capacitor, pero la reproducción
en segundo plano no debe depender únicamente de que un WebView
permanezca activo.

Se debe desarrollar o integrar un adaptador nativo que gestione:

-   Sesión multimedia.
-   Notificación de reproducción.
-   Controles de bloqueo.
-   Servicio de reproducción en primer plano según las reglas de
    Android.
-   Ciclo de vida del audio.
-   Enrutamiento de salida.
-   Recuperación tras interrupciones.

Evaluar si el motor Rust puede ejecutarse como biblioteca nativa
compartida y cómo intercambiar buffers o planes con el reproductor
nativo.

### 11.3 Código compartido

Compartir contratos, modelos, planner y algoritmos independientes de
plataforma cuando sea viable.

No forzar que el mismo backend de salida de audio funcione en navegador
y Android si las restricciones de plataforma son diferentes.

------------------------------------------------------------------------

## 12. Consumo de recursos

### 12.1 Principio

El servidor Subsonic no debe ejecutar el análisis ni la mezcla.

El dispositivo realiza el análisis durante la preparación de descargas y
la mezcla durante la reproducción.

### 12.2 Optimizaciones

-   Análisis una sola vez por huella de archivo y versión de analizador.
-   Análisis incremental para canciones nuevas.
-   Quick Analysis antes de Deep Analysis.
-   Cola de trabajos con prioridad.
-   Pausar o reducir análisis profundo con batería baja.
-   Preferir análisis profundo durante carga y Wi-Fi, si el usuario lo
    permite.
-   No analizar mientras se reproduce si el resultado ya existe.
-   Preparar solamente las próximas pistas de la cola.
-   Procesar audio por bloques.
-   Limitar memoria y buffers.
-   Liberar decodificadores y recursos al terminar una transición.

### 12.3 Presupuestos de rendimiento

Los valores de RAM y CPU deben establecerse mediante prototipos y
mediciones reales. No se deben presentar estimaciones preliminares como
garantías.

Medir al menos:

-   RAM durante reproducción.
-   CPU durante mezcla.
-   CPU durante Quick Analysis.
-   CPU durante Deep Analysis.
-   Batería consumida por hora.
-   Tiempo de análisis por minuto de audio.
-   Tamaño del análisis por canción.
-   Tiempo de inicio de reproducción.
-   Tiempo de preparación de transición.

------------------------------------------------------------------------

## 13. Repositorios de referencia y reutilización

### 13.1 BKmasterplayer

Repositorio: https://github.com/thieggs/bkmasterplayer

Uso previsto:

-   Estudiar la arquitectura de reproductor Subsonic/OpenSubsonic.
-   Investigar el motor Rust.
-   Evaluar algoritmos de AutoMix.
-   Evaluar componentes de análisis musical.
-   Estudiar decodificación y procesamiento.
-   Reutilizar módulos concretos si sus APIs, dependencias y licencias
    son compatibles.

No reutilizar como base obligatoria:

-   La interfaz Flutter, porque el frontend objetivo es React.
-   Integraciones de plataforma que no correspondan al producto.
-   El motor completo sin verificar compatibilidad con navegador y WASM.

El repositorio declara licencia MIT, pero se debe auditar la licencia de
cada dependencia y conservar avisos de copyright y licencia al
reutilizar código.

### 13.2 AutoMix-Local

Repositorio: https://github.com/Kiwai-ytb/AutoMix-Local

Uso previsto:

-   Estudiar el planner.
-   Evaluar puntuaciones de compatibilidad.
-   Estudiar selección de ventanas.
-   Revisar análisis de downbeats.
-   Comparar estrategias de fallback.
-   Utilizarlo como referencia para pruebas y comportamiento esperado.

**Restricción:** no copiar, distribuir ni integrar su código en el
producto hasta verificar una licencia que lo permita o recibir
autorización expresa del titular.

### 13.3 Dependencias candidatas

Evaluar, sin asumir compatibilidad automática:

-   Symphonia: decodificación de audio en Rust.
-   Signalsmith Stretch: time-stretch.
-   Rubato: remuestreo.
-   CPAL: salida de audio nativa.
-   Librosa: análisis musical de referencia o prototipos.
-   Rubber Band: time-stretch y procesamiento, sujeto a su licencia y
    condiciones de distribución.

Antes de adoptar una dependencia, revisar:

1.  Licencia.
2.  Compatibilidad WASM.
3.  Compatibilidad Android.
4.  Rendimiento.
5.  Mantenimiento.
6.  Tamaño del binario.
7.  Requisitos de compilación.
8.  Restricciones de distribución.

------------------------------------------------------------------------

## 14. Interfaz de usuario

### 14.1 Controles principales

-   AutoMix activado/desactivado.
-   Personalidad de mezcla.
-   Estado de preparación de biblioteca.
-   Duración de crossfade.
-   Indicador de canción analizada.
-   Estado offline.
-   Estado de descarga y análisis.

### 14.2 Personalidades

**Suave**

Transiciones discretas, naturales y generalmente más largas.

**DJ**

Prioriza beatmatching, sincronización de compases, EQ y bass swap.

**Adaptive**

Elige automáticamente entre DJ Transition y Smart Crossfade según
compatibilidad y confianza.

Adaptive será el modo predeterminado.

### 14.3 Panel de preparación musical

Mostrar:

-   Canciones descargadas.
-   Canciones analizadas.
-   Canciones pendientes.
-   Análisis básico completado.
-   Análisis profundo completado.
-   Errores recuperables.
-   Espacio utilizado.
-   Acciones para reintentar o pausar.

No presentar una canción como «lista para Adaptive» si el análisis
mínimo requerido no está disponible. Puede mostrarse como reproducible
con crossfade de respaldo.

------------------------------------------------------------------------

## 15. Fases de desarrollo

### Fase 0 --- Auditoría técnica

-   Revisar el repositorio BKmasterplayer.
-   Identificar módulos Rust concretos.
-   Revisar dependencias y licencias.
-   Inspeccionar AutoMix-Local sin copiar código no autorizado.
-   Crear una matriz de reutilización.
-   Definir formatos de audio iniciales.

**Entregable:** informe de auditoría y decisión de dependencias.

### Fase 1 --- Reproductor local y Dual Deck

-   Reproducir un archivo local.
-   Reproducir dos archivos simultáneamente.
-   Implementar crossfade equal-power.
-   Implementar precarga de la siguiente pista.
-   Manejar errores y cambios de cola.

**Entregable:** demo de dos canciones con transición sin cortes.

### Fase 2 --- Descarga y persistencia

-   Integrar Subsonic/OpenSubsonic.
-   Descargar archivos.
-   Verificar integridad.
-   Guardar archivos localmente.
-   Implementar cola persistente.
-   Recuperar descargas interrumpidas.

**Entregable:** biblioteca descargable y reproducible offline.

### Fase 3 --- Análisis musical

-   Implementar Quick Analysis.
-   Guardar BPM, tonalidad y beats.
-   Implementar Deep Analysis.
-   Versionar análisis.
-   Detectar archivos modificados.
-   Implementar panel de preparación.

**Entregable:** biblioteca descargada con perfiles musicales
persistentes.

### Fase 4 --- Adaptive Planner

-   Diseñar puntuación de compatibilidad.
-   Seleccionar puntos de transición.
-   Implementar estrategia DJ.
-   Implementar Smart Crossfade.
-   Implementar fallback.
-   Preparar transiciones anticipadamente.

**Entregable:** selección automática de estrategia.

### Fase 5 --- DSP avanzado

-   Time-stretch.
-   Beatmatching.
-   Bass swap.
-   EQ automatizada.
-   Protección contra clipping.
-   Optimización de audio por bloques.

**Entregable:** transiciones DJ adaptativas.

### Fase 6 --- Android y segundo plano

-   Integración Capacitor.
-   Adaptador de audio nativo.
-   Servicio de reproducción.
-   Controles de bloqueo.
-   Pruebas de batería y ciclo de vida.

**Entregable:** aplicación Android con reproducción offline y en segundo
plano.

### Fase 7 --- Estabilización

-   Pruebas con distintos géneros.
-   Pruebas con archivos problemáticos.
-   Pruebas de biblioteca grande.
-   Pruebas de interrupciones.
-   Medición de CPU, RAM y batería.
-   Corrección de artefactos de mezcla.

**Entregable:** versión candidata estable.

------------------------------------------------------------------------

## 16. Criterios de aceptación

La primera versión funcional se considerará lograda cuando:

-   [ ] El usuario pueda conectarse a un servidor Subsonic.
-   [ ] Pueda descargar una canción.
-   [ ] La descarga se verifique antes del análisis.
-   [ ] La canción tenga análisis básico persistente.
-   [ ] El análisis no se repita si el archivo no cambia.
-   [ ] La canción se reproduzca sin Internet.
-   [ ] Dos canciones locales puedan reproducirse simultáneamente.
-   [ ] El crossfade no produzca silencios accidentales.
-   [ ] La siguiente pista se prepare antes de terminar la actual.
-   [ ] El motor pueda seleccionar Smart Crossfade como fallback.
-   [ ] Un fallo de análisis no impida escuchar la canción.
-   [ ] La cola sobreviva al cierre de la aplicación.

La versión Adaptive avanzada se considerará lograda cuando:

-   [ ] El motor detecte compatibilidad suficiente para una mezcla DJ.
-   [ ] Pueda alinear beats y downbeats.
-   [ ] Pueda ajustar tempo dentro de límites configurados.
-   [ ] Pueda preservar el tono mediante time-stretch.
-   [ ] Pueda realizar bass swap.
-   [ ] Evite mezclas problemáticas cuando detecte superposición vocal.
-   [ ] Use Smart Crossfade cuando la mezcla DJ no sea adecuada.
-   [ ] Funcione sin conexión con archivos descargados.

------------------------------------------------------------------------

## 17. Riesgos y decisiones pendientes

  -----------------------------------------------------------------------
  Riesgo                              Mitigación
  ----------------------------------- -----------------------------------
  AudioWorklet suspendido en móvil    Adaptador nativo Android

  Diferencias de codecs               Matriz de formatos por plataforma

  Alto coste de análisis profundo     Quick Analysis y trabajos en
                                      segundo plano

  Archivo reemplazado en servidor     Huella del contenido

  Falta de licencia de AutoMix-Local  No copiar código hasta aclararlo

  Artefactos de time-stretch          Limitar ratios y probar algoritmos

  Clipping durante mezcla             Ganancia y limitador

  Pérdida de almacenamiento web       Detección de cuotas y recuperación

  Dos motores de audio incompatibles  Un solo renderer por plataforma

  Biblioteca muy grande               Análisis incremental y priorización
  -----------------------------------------------------------------------

### Decisiones todavía abiertas

-   Framework definitivo de empaquetado de escritorio.
-   Motor de decodificación web y nativo.
-   Algoritmo concreto para BPM y tonalidad.
-   Formato compacto de almacenamiento de beatgrid y curvas.
-   Umbrales de compatibilidad DJ.
-   Límites de time-stretch.
-   Estrategia de actualización de análisis entre dispositivos.
-   Política de conservación de archivos descargados.

------------------------------------------------------------------------

## 18. Regla arquitectónica principal

**El servidor entrega música. El dispositivo la estudia. El motor la
mezcla.**

No se debe introducir procesamiento musical en el servidor Subsonic
salvo que exista una necesidad futura demostrada.

El análisis debe ejecutarse preferentemente durante la preparación de
descargas. La reproducción debe reutilizar los resultados guardados y
limitar el trabajo en tiempo real al renderizado y la transición.

El reproductor debe seguir siendo un reproductor funcional incluso
cuando Adaptive AutoMix esté desactivado, cuando falten análisis o
cuando falle un componente avanzado.

------------------------------------------------------------------------

## 19. Próximo paso recomendado

Antes de implementar el sistema completo:

1.  Clonar y auditar BKmasterplayer.
2.  Identificar sus módulos Rust de AutoMix, análisis y audio.
3.  Verificar qué partes compilan para WASM y cuáles requieren adaptador
    nativo.
4.  Revisar la licencia de AutoMix-Local.
5.  Construir una prueba de concepto con dos archivos locales y
    crossfade.
6.  Añadir análisis persistente.
7.  Implementar el planner Adaptive.

**No comenzar por el analizador. Comenzar por una reproducción Dual Deck
estable.**

Ese es el cimiento sobre el que se construirá todo Adaptive AutoMix.
