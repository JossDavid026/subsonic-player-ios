# Actualizaciones de Disaylix

El catálogo se consulta al abrir la app y cada seis horas mientras está en primer plano.
Si GitHub no responde, la siguiente consulta se intenta en un intervalo de 15 minutos o al regresar a la app después de ese plazo.
«Más tarde» guarda la versión omitida en la instalación.

Android toma la versión instalada del gestor de paquetes y el canal de `BuildConfig.TV_RELEASE`.
Los dos canales usan `com.subsonic.player` y mantienen su propio orden de códigos. El APK móvil
instalado en hardware de TV conserva el canal móvil. La app verifica la compatibilidad de SDK
y ABI con los datos del dispositivo y prefiere su primera ABI compatible. Si un APK por ABI y
uno universal tienen el mismo código, prefiere el primero. La navegación del aviso en TV usa
los controles de foco que ya usa la app.

«Descargar» inicia la transferencia. Al salir de la app o elegir «Pausar», se detiene. «Reanudar
descarga» solicita los bytes pendientes. Si el servidor entrega el archivo completo, se empieza
desde cero. La caché privada puede conservar el avance entre sesiones hasta que Android la
limpie o el usuario elija un APK distinto. La app comprueba el tamaño, SHA-256, identificador,
canal y código del APK antes de abrir el instalador en primer plano. Si la app deja el primer
plano al terminar, la persona puede elegir «Abrir instalador» al regresar. En Android 8 o posterior, la
pantalla «Instalar apps desconocidas» permite habilitar el permiso de Disaylix. Al volver, la
persona vuelve a elegir «Abrir instalador». Android verifica la firma y pide confirmación.

En iOS la app toma la versión y el número de compilación del bundle instalado y comprueba
el mínimo de iOS de la entrega. La fuente conserva el identificador original del IPA, que
SideStore puede cambiar al firmarlo para una cuenta. En SideStore, agrega la URL de la fuente
en Explorar → Fuentes la primera vez. Después, abre Mis apps y elige la actualización.

## Hospedaje

Se eligió GitHub Releases en el repositorio público `JossDavid026/subsonic-player-ios`.
Los clientes conservan estos puntos de consulta en cada entrega estable.

| Archivo | Punto de consulta |
| --- | --- |
| Manifiesto de Android e iOS | [manifest.json](https://github.com/JossDavid026/subsonic-player-ios/releases/latest/download/manifest.json) |
| Fuente para SideStore | [apps.json](https://github.com/JossDavid026/subsonic-player-ios/releases/latest/download/apps.json) |

Las URLs de descarga de APK, IPA e icono apuntan a la etiqueta específica del release.
Los JSON vacíos de `release-updates/` son plantillas sin versiones instalables. Las URLs
estables estarán disponibles al publicar el primer release estable con ambos JSON generados.
Mientras GitHub responda con 404, la app seguirá abriendo con normalidad.

## Generar los archivos para una entrega autorizada

Usa Python 3.10 o posterior, `aapt2` y `apksigner` de Android SDK Build Tools.
Prepara los APK finales ya firmados con la misma firma de las entregas instaladas,
el IPA exportado con el identificador original, un PNG real para la fuente y las
notas de la entrega. El icono del proyecto está en `assets/icon.png`.

```sh
python3 scripts/generate-release-updates.py \
  --tag "$ETIQUETA_RELEASE" --release-date "$FECHA_ISO" \
  --apk-mobile "$APK_ARM64" --apk-mobile "$APK_ARMV7" \
  --apk-tv "$APK_TV" --ipa "$IPA" --icon assets/icon.png \
  --developer-name "$DESARROLLADOR" --app-description "$DESCRIPCION_APP" \
  --notes-file "$NOTAS_ARCHIVO" --output-dir "$DIRECTORIO_NUEVO" \
  --aapt2 "$BUILD_TOOLS/aapt2" --apksigner "$BUILD_TOOLS/apksigner"
```

Usa una etiqueta real y una fecha `AAAA-MM-DD`. Repite `--apk-mobile` para cada variante
publicada o pasa el APK universal. El nombre de archivo de cada binario debe ser único y
conservarse al adjuntarlo. El generador verifica la firma de los APK, lee sus códigos, SDK y
ABI de los APK y comprueba el canal con el permiso `FOREGROUND_SERVICE_DATA_SYNC`, presente
en móvil y excluido en TV. El generador lee el `Info.plist` de la app principal dentro del
IPA, calcula los SHA-256 y tamaños de los binarios finales y deja `manifest.json`, `apps.json`
y `disaylix-icon.png` en el directorio nuevo. `versions[].sha256` permite que SideStore
verifique el IPA antes de instalar.

## Publicar cuando se autorice la entrega

1. Prepara un borrador de GitHub Release con la etiqueta usada al generar los JSON, referida
   al commit de los binarios. Compara `apksigner verify --print-certs` de cada canal con su
   entrega anterior. Verifica que el APK sube el código respecto al instalado en ese canal y
   que el IPA sube la versión o el build.
2. Adjunta al borrador los APK firmados, el IPA, el PNG y los dos JSON generados. Usa los
   nombres originales y verifica que los SHA-256 y tamaños correspondan a los archivos que
   subirás. Conserva juntos los canales de Android y la entrada de iOS en el catálogo estable.
3. Publica el borrador como release estable y selecciónalo como el más reciente (`Latest`).
   En las entregas siguientes, incluye de nuevo ambos JSON con los nombres exactos.
4. Desde una sesión sin autenticar, comprueba por HTTPS que las URLs estables entregan los JSON
   generados y que las URLs por etiqueta descargan los archivos con el tamaño y SHA-256 esperados.
   Comprueba en Android teléfono y TV que la instalación pide confirmación y en SideStore que
   la misma URL refresca el catálogo y ofrece el IPA correcto.

Referencias oficiales de formato y publicación.
[SideStore App Sources](https://docs.sidestore.io/docs/advanced/app-sources),
[AltStore Make a Source](https://faq.altstore.io/developers/make-a-source),
[verificación de SideStore](https://github.com/SideStore/SideStore/blob/develop/SideStore/Core/Operations/PipelineOperations/VerifyAppOperation.swift),
[GitHub Releases](https://docs.github.com/en/repositories/releasing-projects-on-github/linking-to-releases),
[Android FileProvider](https://developer.android.com/reference/androidx/core/content/FileProvider),
[Android PackageManager](https://developer.android.com/reference/android/content/pm/PackageManager#canRequestPackageInstalls())
y [visibilidad del instalador](https://developer.android.com/training/package-visibility/declaring).
