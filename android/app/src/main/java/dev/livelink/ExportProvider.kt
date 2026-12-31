package dev.livelink

import android.content.ContentProvider
import android.content.ContentValues
import android.content.Context
import android.database.Cursor
import android.database.MatrixCursor
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.provider.OpenableColumns
import java.io.File

// Hands exported workouts to whichever app the share menu picks, without
// writing them anywhere public first. Only files in the app's export cache are
// served, and only to apps granted access through the share intent.
class ExportProvider : ContentProvider() {

    override fun onCreate() = true

    private fun fileFor(uri: Uri): File? {
        val name = uri.lastPathSegment ?: return null
        val dir = exportDir(context ?: return null)
        val file = File(dir, name)
        return file.takeIf { it.parentFile == dir && it.exists() }
    }

    override fun openFile(uri: Uri, mode: String): ParcelFileDescriptor? {
        val file = fileFor(uri) ?: return null
        return ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)
    }

    override fun getType(uri: Uri) = "text/csv"

    // Receiving apps ask for the name and size to label the attachment.
    override fun query(uri: Uri, projection: Array<String>?, selection: String?, args: Array<String>?, sort: String?): Cursor? {
        val file = fileFor(uri) ?: return null
        val columns = projection ?: arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE)
        val row = columns.map { column ->
            when (column) {
                OpenableColumns.DISPLAY_NAME -> file.name
                OpenableColumns.SIZE -> file.length()
                else -> null
            }
        }
        return MatrixCursor(columns).apply { addRow(row) }
    }

    override fun insert(uri: Uri, values: ContentValues?): Uri? = null
    override fun delete(uri: Uri, selection: String?, args: Array<String>?) = 0
    override fun update(uri: Uri, values: ContentValues?, selection: String?, args: Array<String>?) = 0

    companion object {
        private const val AUTHORITY = "dev.livelink.exports"

        private fun exportDir(context: Context) = File(context.cacheDir, "exports").apply { mkdirs() }

        // Only the latest export is kept; the share target makes its own copy.
        fun write(context: Context, fileName: String, text: String): File {
            val dir = exportDir(context)
            dir.listFiles()?.forEach { it.delete() }
            val safeName = fileName.replace(Regex("[^A-Za-z0-9 ._-]"), "_")
            return File(dir, safeName).apply { writeText(text) }
        }

        fun uriFor(file: File): Uri = Uri.Builder()
            .scheme("content")
            .authority(AUTHORITY)
            .appendPath(file.name)
            .build()
    }
}
