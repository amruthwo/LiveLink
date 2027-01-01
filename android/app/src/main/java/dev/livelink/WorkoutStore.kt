package dev.livelink

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedWriter
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

private const val MAX_WORKOUTS = 100
private const val MIN_WORKOUT_S = 60     // shorter ones are false starts, not workouts
private const val ROWER_DISTANCE_SCALE = 0.25

// Packet fields, matching buildPacket() in the watch's LiveLinkField.mc.
private const val PROFILE_PACKET = 200
private const val TIMER_MS = 2
private const val TIMER_STATE = 3
private const val HEART_RATE = 4
private const val DISTANCE = 7
private const val CALORIES = 8
private const val ROWER_DISTANCE = 17
private const val SPORT = 23
private const val TIMER_ON = 3
private const val TIMER_OFF = 0
private const val SPORT_ROWING = 2

// Matches the sport codes the watch sends: 1 cycling, 2 rowing, 3 HIIT/training.
private fun sportName(code: Int?) = when (code) {
    SPORT_ROWING -> "row"
    3 -> "hiit"
    else -> "bike"
}

// Keeps the most recent workouts as CSV files in the app's private storage. Each
// packet is written as it arrives, because a workout can stop without warning --
// the app closed, the watch out of range -- so there's no finish step to rely on.
// A summary is worked out the first time a finished workout is listed, and stars
// live in that summary so starred workouts survive the 100-workout limit.
class WorkoutStore(context: Context) {

    val dir = File(context.filesDir, "workouts").apply { mkdirs() }
    private var current: File? = null
    private var writer: BufferedWriter? = null
    private var lastTimerMs = 0
    private var profileRow: String? = null

    @Synchronized
    fun record(packet: List<Int>) {
        val row = "${System.currentTimeMillis()},${packet.joinToString(",")}"
        if (packet[0] == PROFILE_PACKET) {
            profileRow = row
        } else {
            val timerMs = packet.getOrNull(TIMER_MS) ?: 0
            val running = packet.getOrNull(TIMER_STATE) == TIMER_ON
            if (running && (writer == null || timerMs < lastTimerMs - 5000)) begin(packet)
            lastTimerMs = timerMs
        }
        writer?.apply {
            write(row)
            newLine()
            flush()
        }
        // The data field keeps sending while the watch shows its summary screen.
        if (packet[0] != PROFILE_PACKET && packet.getOrNull(TIMER_STATE) == TIMER_OFF) close()
    }

    private fun begin(packet: List<Int>) {
        close()
        val stamp = SimpleDateFormat("yyyyMMdd_HHmmss", Locale.US).format(Date())
        val file = File(dir, "workout_${stamp}_${sportName(packet.getOrNull(SPORT))}.csv")
        current = file
        writer = file.bufferedWriter().also { w ->
            profileRow?.let {
                w.write(it)
                w.newLine()
            }
        }
        prune()
    }

    @Synchronized
    fun close() {
        writer?.close()
        writer = null
        current = null
    }

    private fun workouts(): List<File> =
        dir.listFiles { f -> f.extension == "csv" }.orEmpty().sortedByDescending { it.name }

    private fun prune() {
        workouts().filterNot { isStarred(it) }.drop(MAX_WORKOUTS).forEach(::remove)
    }

    private fun remove(file: File) {
        file.delete()
        summaryFile(file).delete()
    }

    private fun isStarred(file: File): Boolean {
        val cached = summaryFile(file)
        return cached.exists() && JSONObject(cached.readText()).optBoolean("starred")
    }

    private fun summaryFile(csv: File) = File(dir, "${csv.nameWithoutExtension}.json")

    private fun find(id: String): File? = workouts().firstOrNull { it.name == id }

    @Synchronized
    fun list(): String {
        val out = JSONArray()
        for (file in workouts()) {
            if (file == current) continue
            val summary = summaryOf(file) ?: continue
            out.put(summary)
        }
        return out.toString()
    }

    private fun summaryOf(file: File): JSONObject? {
        val cached = summaryFile(file)
        if (cached.exists()) {
            val json = JSONObject(cached.readText())
            // Kept under an older, shorter limit: drop it now unless it was starred.
            if (json.optInt("seconds") >= MIN_WORKOUT_S || json.optBoolean("starred")) return json
            remove(file)
            return null
        }

        val summary = summarize(file)
        if (summary == null) {
            file.delete()
            return null
        }
        cached.writeText(summary.toString())
        return summary
    }

    // Returns null for a workout too short to be worth keeping.
    private fun summarize(file: File): JSONObject? {
        var startMs = 0L
        var durationMs = 0
        var kcal = 0
        var distance = 0.0
        var sport = "bike"
        var heartSum = 0L
        var heartCount = 0
        var maxHeart = 0

        file.forEachLine { line ->
            val parts = line.split(',')
            val packet = parts.drop(1).map { it.toIntOrNull() ?: -1 }
            if (packet.isEmpty() || packet[0] == PROFILE_PACKET || packet.size <= SPORT) return@forEachLine
            if (startMs == 0L) startMs = parts[0].toLongOrNull() ?: 0L
            sport = sportName(packet[SPORT])
            if (packet[TIMER_MS] > durationMs) durationMs = packet[TIMER_MS]
            if (packet[CALORIES] > kcal) kcal = packet[CALORIES]
            val meters = if (sport == "row") packet[ROWER_DISTANCE] * ROWER_DISTANCE_SCALE else packet[DISTANCE].toDouble()
            if (meters > distance) distance = meters
            if (packet[TIMER_STATE] == TIMER_ON && packet[HEART_RATE] > 0) {
                heartSum += packet[HEART_RATE]
                heartCount += 1
                if (packet[HEART_RATE] > maxHeart) maxHeart = packet[HEART_RATE]
            }
        }

        if (durationMs < MIN_WORKOUT_S * 1000) return null
        return JSONObject()
            .put("id", file.name)
            .put("startMs", startMs)
            .put("sport", sport)
            .put("seconds", durationMs / 1000)
            .put("meters", distance)
            .put("kcal", kcal)
            .put("avgHr", if (heartCount > 0) heartSum / heartCount else 0)
            .put("maxHr", maxHeart)
    }

    @Synchronized
    fun read(id: String): String? = find(id)?.readText()

    @Synchronized
    fun delete(id: String) {
        val file = find(id) ?: return
        if (file != current) remove(file)
    }

    @Synchronized
    fun setStarred(id: String, starred: Boolean) {
        val file = find(id) ?: return
        val summary = summaryOf(file) ?: return
        summaryFile(file).writeText(summary.put("starred", starred).toString())
    }
}
