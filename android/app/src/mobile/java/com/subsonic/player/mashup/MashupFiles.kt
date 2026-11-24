package com.subsonic.player.mashup

import java.io.File
import java.io.FileOutputStream
import java.util.UUID

/** Only complete directories become visible to list/open. All paths originate here. */
internal class MashupFiles(cache: File, documents: File, scope: String) {
    init { require(scope.matches(Regex("[0-9a-f]{32}"))) }
    private val previews = File(cache, "mashup/$scope")
    private val library = File(documents, "mashup/$scope")
    private fun id(value: String): String {
        require(UUID.fromString(value).toString() == value)
        return value
    }

    fun preview(session: String, key: String): File {
        val dir = File(previews, id(session))
        check(dir.isDirectory || dir.mkdirs())
        return File(dir, "${id(key)}.wav")
    }

    fun release(session: String) = File(previews, id(session)).deleteRecursively()

    fun prune(now: Long) {
        val cutoff = now - 24L * 60 * 60 * 1000
        previews.listFiles()?.filter { it.lastModified() < cutoff }?.forEach { it.deleteRecursively() }
        library.listFiles()?.filter { it.name.startsWith(".") && it.lastModified() < cutoff }?.forEach { it.deleteRecursively() }
    }

    fun audio(key: String) = File(File(library, id(key)), "mix.wav")
    fun metadata(key: String) = File(File(library, id(key)), "project.json")
    fun list(): List<String> = library.listFiles().orEmpty().mapNotNull {
        it.name.takeIf { name -> runCatching { id(name) }.isSuccess && metadata(name).isFile }
    }

    fun save(key: String, source: File, project: String) {
        val destination = File(library, id(key))
        check(!destination.exists()) { "Ese proyecto ya existe." }
        check(source.isFile && source.length() > 44) { "La previsualización ya no está disponible." }
        check(library.isDirectory || library.mkdirs())
        check(library.usableSpace > source.length() + project.toByteArray().size) { "Falta espacio para guardar el mashup." }
        val staging = File(library, ".save-${UUID.randomUUID()}")
        check(staging.mkdir())
        try {
            source.inputStream().use { input ->
                FileOutputStream(File(staging, "mix.wav")).use { output -> input.copyTo(output); output.fd.sync() }
            }
            FileOutputStream(File(staging, "project.json")).use { output ->
                output.write(project.toByteArray()); output.fd.sync()
            }
            check(staging.renameTo(destination)) { "No se pudo publicar el proyecto." }
        } finally { staging.deleteRecursively() }
    }

    fun remove(key: String) {
        val dir = File(library, id(key))
        if (!dir.exists()) return
        val retired = File(library, ".delete-${UUID.randomUUID()}")
        check(dir.renameTo(retired) && retired.deleteRecursively()) { "No se pudo eliminar el proyecto completo." }
    }
}
