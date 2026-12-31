package dev.livelink

import android.content.Context
import android.net.Uri
import android.provider.OpenableColumns
import org.json.JSONObject
import java.io.File
import java.util.zip.ZipEntry
import java.util.zip.ZipInputStream
import java.util.zip.ZipOutputStream

private const val PREFS = "backup"
private const val KEY_URI = "uri"
private const val KEY_LAST_MS = "lastMs"
private const val KEY_ERROR = "error"
private const val PROGRESS_ENTRY = "progress.json"
private const val WORKOUT_PREFIX = "workouts/"

// Backs everything up to one zip file the user picked once with the system file
// picker, usually in Google Drive. Picking it through Android grants lasting
// access, so the file can be rewritten after each workout without asking again
// and without any Google sign-in setup.
class Backup(private val context: Context, private val workouts: WorkoutStore, private val progress: ProgressStore) {

    private val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    val location: Uri? get() = prefs.getString(KEY_URI, null)?.let(Uri::parse)

    fun setLocation(uri: Uri) {
        prefs.edit().putString(KEY_URI, uri.toString()).remove(KEY_ERROR).apply()
    }

    fun status(): String {
        val uri = location
        return JSONObject()
            .put("name", uri?.let(::displayName) ?: "")
            .put("lastMs", prefs.getLong(KEY_LAST_MS, 0))
            .put("error", prefs.getString(KEY_ERROR, "") ?: "")
            .toString()
    }

    private fun displayName(uri: Uri): String = try {
        context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
            if (c.moveToFirst()) c.getString(0) else null
        } ?: "Backup file"
    } catch (e: Exception) {
        "Backup file"
    }

    @Synchronized
    fun write(): Boolean {
        val uri = location ?: return false
        return try {
            context.contentResolver.openOutputStream(uri, "wt")?.use { out ->
                ZipOutputStream(out).use { zip ->
                    if (progress.file.exists()) add(zip, PROGRESS_ENTRY, progress.file)
                    workouts.dir.listFiles().orEmpty().filter { it.isFile }.forEach {
                        add(zip, WORKOUT_PREFIX + it.name, it)
                    }
                }
            } ?: error("Couldn't open the backup file")
            prefs.edit().putLong(KEY_LAST_MS, System.currentTimeMillis()).remove(KEY_ERROR).apply()
            true
        } catch (e: Exception) {
            prefs.edit().putString(KEY_ERROR, e.message ?: e.javaClass.simpleName).apply()
            false
        }
    }

    private fun add(zip: ZipOutputStream, name: String, file: File) {
        zip.putNextEntry(ZipEntry(name))
        file.inputStream().use { it.copyTo(zip) }
        zip.closeEntry()
    }

    // Replaces local history and progress with the backup's. Only names this app
    // writes are accepted, so a crafted zip can't reach outside its folders.
    @Synchronized
    fun restore(uri: Uri): Int {
        var restored = 0
        context.contentResolver.openInputStream(uri)?.use { input ->
            ZipInputStream(input).use { zip ->
                var entry = zip.nextEntry
                while (entry != null) {
                    val name = entry.name
                    val target = when {
                        name == PROGRESS_ENTRY -> progress.file
                        name.startsWith(WORKOUT_PREFIX) && !name.contains("..") && name.count { it == '/' } == 1 ->
                            File(workouts.dir, name.removePrefix(WORKOUT_PREFIX))
                        else -> null
                    }
                    if (target != null && !entry.isDirectory) {
                        target.outputStream().use { zip.copyTo(it) }
                        if (target.extension == "csv") restored += 1
                    }
                    entry = zip.nextEntry
                }
            }
        } ?: error("Couldn't open the backup file")
        return restored
    }
}
