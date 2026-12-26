package app.textora

import java.net.URI
import java.net.URLEncoder

/** The computer that runs Textora, from the link that "textora app --phone" shows. */
data class ComputerLink(val address: String, val key: String) {
    /** Opens the library. The page takes the key out of the address. */
    val page get() = "$address/app/#/key/$key"

    /** The start page with a video link filled in. */
    fun pageToAdd(videoLink: String) = "$address/app/#/add/${URLEncoder.encode(videoLink, "UTF-8")}"

    fun owns(url: String): Boolean = url == address || url.startsWith("$address/")

    companion object {
        private val LINK = Regex("""(https?://[^/?#\s@]+)/app/?#/key/(tx_\w+)""")
        private val YOUTUBE = Regex("""https?://(?:www\.|m\.|music\.)?(?:youtube\.com|youtu\.be)/\S+""", RegexOption.IGNORE_CASE)

        fun parse(text: String): ComputerLink? {
            val (address, key) = LINK.matchEntire(text.trim())?.destructured ?: return null
            val host = runCatching { URI(address).host }.getOrNull() ?: return null
            // Without https the key could be read on the way, so it must not leave the home network
            return if (address.startsWith("https:") || isAtHome(host)) ComputerLink(address, key) else null
        }

        fun isAtHome(host: String): Boolean {
            if (host == "localhost" || host.endsWith(".local")) return true
            val parts = host.split(".").map { it.toIntOrNull() ?: return false }
            if (parts.size != 4 || parts.any { it !in 0..255 }) return false
            val (a, b) = parts
            return a == 10 || a == 127 || (a == 192 && b == 168) || (a == 172 && b in 16..31)
        }

        /** The first YouTube link in a text that another app shared. */
        fun videoIn(text: String): String? = YOUTUBE.find(text)?.value
    }
}
