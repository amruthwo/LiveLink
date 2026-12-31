package dev.livelink

import android.content.Context
import java.io.File

// Holds the dashboard's progress -- XP, streaks, trophies, records, settings and
// the weight log -- as one JSON document. It outlives pruned workout files, so a
// trophy earned on workout 3 is still there after workout 103.
class ProgressStore(context: Context) {

    val file = File(context.filesDir, "progress.json")

    @Synchronized
    fun load(): String = if (file.exists()) file.readText() else ""

    // Written to a temporary file first so a crash mid-write can't leave half a file.
    @Synchronized
    fun save(json: String) {
        val temp = File(file.parentFile, "${file.name}.tmp")
        temp.writeText(json)
        temp.renameTo(file)
    }
}
