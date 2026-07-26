# Subsistema profesional de alarmas

## Flujo implementado en Android

1. `AlarmManager` programa una alarma exacta con un `PendingIntent` independiente por alarma.
2. `AlarmReceiver` persiste el disparo y arranca `AlarmRingingService` inmediatamente.
3. El servicio se vuelve foreground, reproduce el tono de alarma en el canal de audio de alarmas, vibra si corresponde y publica una notificación de máxima prioridad.
4. La notificación ofrece **Posponer** y **Detener**, incluso antes de que React Native termine de arrancar.
5. La pantalla puede mostrarse sobre el bloqueo mediante full-screen intent, sujeto al permiso del sistema.
6. React Native carga la configuración y la música elegida. Sólo después de iniciar TrackPlayer detiene el tono nativo, haciendo un relevo seguro.

Esta división sigue responsabilidad única: agenda, receptor, servicio audible y selección musical no se mezclan. También evita modificar el volumen multimedia global del usuario; el código anterior lo llevaba al máximo sin restaurarlo.

## Casos que deben probarse en dispositivo real

- Pantalla encendida, bloqueada y apagada.
- App visible, en segundo plano, eliminada de recientes y proceso terminado.
- Dispositivo sin red con canción/playlist remota y con contenido offline.
- Modo silencio, No molestar y volumen de alarma bajo/alto.
- Posponer desde la pantalla y desde la notificación con 1, 5 y 30 minutos.
- Detener desde ambos lugares y confirmar que cesan sonido y vibración.
- Alarmas simultáneas o separadas por menos de un minuto.
- Permisos de alarma exacta, notificaciones y full-screen intent desactivados.
- Samsung/Xiaomi/Pixel con optimización de batería activa.

## Pendientes de máxima prioridad

- Reprogramar alarmas después de reiniciar el dispositivo. Requiere persistir en almacenamiento nativo hora, días y opciones, y un `BOOT_COMPLETED` receiver.
- Añadir un estado visible de “alarma verificada”: exactitud, notificaciones, pantalla completa y optimización de batería.
- Permitir escoger un tono local de respaldo y una subida gradual de volumen sin alterar el ajuste global.
- Añadir pruebas instrumentadas con un disparo a corto plazo y validación de acciones de notificación.
- Implementar paridad nativa en iOS; este respaldo profesional se añadió a Android, donde ya existían los módulos propios.

## Descargas y temporizador

El temporizador ya usa `AlarmManager` y una notificación con cronómetro descendente nativo, por lo que el tiempo continúa mostrándose aunque JavaScript se suspenda. La siguiente mejora debe agregar una acción segura de cancelar sincronizada con el store.

Las descargas actuales informan progreso por canción/playlist mientras JavaScript vive, pero no son todavía un trabajo nativo reanudable. Para notificaciones de bytes realmente en tiempo real y continuidad tras cerrar la app, la solución correcta es un `ForegroundService`/WorkManager con cola persistida, reintentos, restricciones Wi-Fi, pausa/reanudación y puente de eventos; no conviene fingir esa garantía con un simple aviso desde JS.
