# Subsonic Player para iOS con GitHub Actions

El proyecto Xcode de `ios/` está configurado para iPhone y iPad con iOS 16.0 o posterior, identificador `com.subsonic.player`, versión **1.9.3** y número de build **1**. La primera compilación y la primera instalación en un dispositivo siguen pendientes.

## Qué se preparó

- El runner usa macOS 15, Xcode 16.4, Node.js 20 y CocoaPods 1.16.2. `npm ci` instala las versiones de `package-lock.json` y ejecuta el `postinstall`. El parche Kotlin de TrackPlayer aplica las mismas sustituciones con `sed` de BSD y GNU, de modo que también funciona al instalar las dependencias en un Mac. [Imagen macOS 15 de GitHub](https://github.com/actions/runner-images/blob/main/images/macos/macos-15-arm64-Readme.md).
- CocoaPods integra los módulos Expo y los pods de React Native, incluidos TrackPlayer y SwiftAudioEx. Xcode usa el esquema compartido `SubsonicPlayer` y el proyecto nativo existente. Los ajustes equivalentes de Expo están en `app.json`. El workflow prescinde de Expo Prebuild y EAS. [Expo BuildProperties](https://docs.expo.dev/versions/v54.0.0/sdk/build-properties/).
- `Info.plist` habilita el audio en segundo plano y declara acceso a la cámara, Fotos y la red local. Para la primera prueba de streaming, usa un servidor HTTPS con certificado de confianza. El acceso a un servidor privado por HTTP está contemplado para `.local` y los rangos IPv4 privados y CGNAT indicados en la configuración. Autoriza **Red local** en el dispositivo cuando iOS lo solicite. [Privacidad de la red local en iOS](https://developer.apple.com/documentation/technotes/tn3179-understanding-local-network-privacy), [Excepciones de ATS](https://developer.apple.com/documentation/bundleresources/information-property-list/nsapptransportsecurity/nsallowslocalnetworking).
- Xcode construye para `iphoneos` en Release y deshabilita la firma con `CODE_SIGNING_ALLOWED=NO`. El script `scripts/package-ios-unsigned-ipa.sh` localiza `SubsonicPlayer.app`, verifica que el ejecutable ARM64 sea de dispositivo y comprueba que incluya el bundle JavaScript. Empaqueta `Payload/SubsonicPlayer.app`, verifica la integridad ZIP y entrega el IPA a GitHub Actions como Artifact.
- El paso de audio prepara Rust 1.96.0 para `aarch64-apple-ios`, compila whisper.cpp para el SDK de dispositivo y verifica los SHA-256 del modelo Tiny Q5_1 y de ONNX Runtime 1.23.2. El slice ARM64 de ONNX Runtime exige iOS 16.0. El port usa la CPU y los modelos empaquetados. [Distribución del XCFramework](https://github.com/VOICEVOX/onnxruntime-builder/releases/tag/onnxruntime-1.23.2).
- El primer build debe verificar CocoaPods, los enlaces de Rust y whisper.cpp y la carga del framework embebido. En el teléfono, prueba reproducción y controles del sistema, Stems y mezcla A/B, AutoMix entre dos archivos, ecualización y mejora, Mashup con exportación WAV, Opus sin red, restauración de descargas, importación desde Archivos y alarmas por notificación local.

## 1. Crea el repositorio en GitHub

1. Crea una cuenta en [GitHub](https://github.com/signup) si hace falta e inicia sesión en el navegador.
2. Abre **New repository**, escribe `subsonic-player` y elige la visibilidad al crearlo. Usa **Private** si quieres que el código quede accesible solo para ti y las personas a quienes invites.
3. Crea el repositorio vacío. Deja desmarcadas las opciones para agregar README, `.gitignore` o licencia, porque el proyecto ya tiene sus archivos e historial.
4. Copia la URL HTTPS que muestra GitHub, por ejemplo `https://github.com/TU-USUARIO/subsonic-player.git`. [Importar un repositorio local con Git](https://docs.github.com/en/migrations/importing-source-code/using-the-command-line-to-import-source-code/adding-locally-hosted-code-to-github).

## 2. Configura Git e inicia sesión desde la terminal

Instala [Git](https://git-scm.com/install/) y [GitHub CLI](https://cli.github.com/) en el equipo que tiene el proyecto si hace falta. Cambia el nombre y el correo de ejemplo por los tuyos. Usa un correo verificado en GitHub o el correo `noreply` que ves en **Settings → Emails**. `git config` configura la autoría de los commits para este repositorio. [Configurar el nombre en Git](https://docs.github.com/en/get-started/git-basics/setting-your-username-in-git).

```bash
cd /srv/projects/Personales/subsonic-player
git config user.name "Tu nombre"
git config user.email "TU-CORREO-DE-GITHUB"
gh auth login --hostname github.com --git-protocol https --web
gh auth setup-git
gh auth status
```

Sigue el inicio de sesión en el navegador y regresa a la terminal cuando `gh` confirme la autorización. Puedes hacer el paso de navegador desde otro equipo si la terminal te muestra un código de dispositivo. [Autenticación con GitHub CLI](https://docs.github.com/en/github-cli/github-cli/authenticating-with-github-cli).

## 3. Revisa y sube el código

El proyecto ya tiene Git y un remoto `gitea`. Agrega GitHub como un remoto separado y reemplaza `TU-USUARIO` por tu usuario real.

```bash
git remote -v
git remote add github https://github.com/TU-USUARIO/subsonic-player.git
git remote get-url github
git branch --show-current
git status --short
git diff --stat
```

Revisa los cambios locales de iOS y los cambios de Android o TV que ya estaban en el árbol. Incluye el workflow, el script, `ios/`, `package-lock.json` y los archivos de código nuevos de los que dependa la rama que vas a subir. Revisa también el historial que vas a compartir. Deja fuera credenciales, archivos `.env` privados, binarios y certificados. Los APK locales de `android/signed/` y los resultados de compilación que cubren los `.gitignore` pueden permanecer en disco.

Si quieres incluir todos los cambios visibles después de revisarlos, usa `git add -A -- .`. Para escoger cambios, usa `git add` con sus rutas. Comprueba la selección antes de confirmar y subir. Los comandos siguientes suponen que estás en `main`.

```bash
git diff --cached --stat
git diff --cached --check
git commit -m "build(ios): prepara IPA sin firma en GitHub Actions"
git push github main
```

En GitHub, confirma en **Code** que la rama predeterminada contiene `.github/workflows/ios-unsigned-ipa.yml`. El botón para ejecutar el workflow requiere que el archivo exista en esa rama. [Ejecución manual de workflows](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow).

## 4. Habilita Actions y ejecuta el workflow cuando estés listo

1. En el repositorio, abre **Settings → Actions → General**. Si Actions está deshabilitado, habilítalo con una política que permita `actions/checkout`, `actions/setup-node` y `actions/upload-artifact`. Guarda el cambio. El workflow usa el permiso de lectura del repositorio y funciona sin secretos de firma. [Configuración de GitHub Actions](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/enabling-features-for-your-repository/managing-github-actions-settings-for-a-repository).
2. Si el repositorio es privado, revisa en **Billing and licensing** la cuota de Actions para el runner macOS. [Tarifas de GitHub-hosted runners](https://docs.github.com/en/billing/reference/actions-runner-pricing).
3. Abre **Actions → iOS IPA sin firma → Run workflow**. Elige `main` y confirma **Run workflow**. El único evento configurado en el YAML es `workflow_dispatch`. [Ejecución manual de workflows](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow).
4. Abre la ejecución y el job **unsigned-ipa**. Si falla, abre el primer paso que marca error. Guarda el mensaje de CocoaPods, Xcode o el empaquetador para revisar la causa. `pod install` resuelve las versiones transitivas en el runner hasta que el proyecto tenga su primer `Podfile.lock` validado.

## 5. Descarga el Artifact

Cuando la ejecución termine en verde, encuentra **Artifacts** al pie de su página y descarga **SubsonicPlayer-iOS-unsigned**. Descomprime el ZIP de GitHub para extraer `SubsonicPlayer-unsigned.ipa`. Conserva el IPA tal cual. El workflow solicita 14 días de retención. [Descargar Artifacts de una ejecución](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/download-workflow-artifacts).

## 6. Firma e instala con SideStore

Haz estos pasos después de obtener el IPA. Para generar el archivo en GitHub no necesitas una cuenta de Apple. Para firmarlo en tu dispositivo mediante SideStore sí necesitas una cuenta Apple, que puede ser gratuita.

1. Consulta los requisitos de SideStore. Instala **iloader** en tu computadora y **LocalDevVPN** en el iPhone o iPad. Conecta el dispositivo por USB, confía en el equipo cuando iOS lo pida e inicia sesión en iloader para instalar **SideStore (Stable)**. [Requisitos](https://docs.sidestore.io/docs/installation/prerequisites.html), [Instalación oficial](https://docs.sidestore.io/docs/installation/install.html).
2. En el dispositivo, confía en tu cuenta de desarrollador desde **Configuración → General → VPN y administración de dispositivos**. Habilita **Modo de desarrollador** en **Privacidad y seguridad** si tu versión de iOS lo requiere. Conecta **LocalDevVPN**, inicia sesión en SideStore con la misma cuenta Apple y refresca SideStore desde **My Apps**. [Instalación oficial](https://docs.sidestore.io/docs/installation/install.html).
3. Copia `SubsonicPlayer-unsigned.ipa` a **Archivos** del dispositivo. Con **LocalDevVPN** conectado, abre **SideStore → My Apps**, pulsa **+** y selecciona el IPA. SideStore lo firma para tu dispositivo y lo instala. Abre Subsonic Player desde la pantalla de inicio. [Preguntas frecuentes de SideStore](https://docs.sidestore.io/docs/faq.html).
4. Refresca SideStore y Subsonic Player antes de que venza el contador de **My Apps**. Si una actualización de iOS invalida el emparejamiento, vuelve a generarlo según el procedimiento de SideStore. [Instalación oficial](https://docs.sidestore.io/docs/installation/install.html).

Con firma gratuita, el perfil vence a los **7 días**. Apple limita la cuenta a **10 identificadores de app** y **3 dispositivos registrados** dentro de ese periodo, con **hasta 3 apps** instaladas por dispositivo. SideStore ocupa un lugar. La cuenta gratuita sirve para pruebas personales. La publicación mediante App Store o TestFlight requiere una membresía del Apple Developer Program. [Cuenta gratuita y Personal Team de Apple](https://developer.apple.com/help/account/basics/about-your-developer-account), [Límites en SideStore](https://docs.sidestore.io/docs/faq.html).
