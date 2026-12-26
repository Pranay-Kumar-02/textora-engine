package app.textora

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ComputerLinkTest {
    private val link = "http://192.168.1.7:8000/app/#/key/tx_live_ab12"

    @Test fun readsTheLinkFromTheCode() {
        assertEquals(ComputerLink("http://192.168.1.7:8000", "tx_live_ab12"), ComputerLink.parse(" $link\n"))
        assertEquals(link, ComputerLink.parse(link)!!.page)
        assertEquals("https://textora.example", ComputerLink.parse("https://textora.example/app/#/key/tx_a")!!.address)
    }

    @Test fun refusesWhatIsNotAHomeComputer() {
        for (text in listOf(
            "", "hello", "http://192.168.1.7:8000/app/", "http://example.com/app/#/key/tx_a", "http://8.8.8.8/app/#/key/tx_a",
            "http://172.32.0.1/app/#/key/tx_a", "http://192.168.1.7@evil.example/app/#/key/tx_a", "http://192.168.1.7.evil.example/app/#/key/tx_a",
            "javascript:alert(1)//http://10.0.0.1/app/#/key/tx_a", "ftp://10.0.0.1/app/#/key/tx_a",
        )) assertNull(text, ComputerLink.parse(text))
    }

    @Test fun keepsOtherWebsitesOutOfTheApp() {
        val computer = ComputerLink.parse(link)!!
        assertTrue(computer.owns("http://192.168.1.7:8000/developer/"))
        for (url in listOf("http://192.168.1.7:80001/", "http://192.168.1.7:8000.evil.example/", "http://192.168.1.7:8000@evil.example/", "https://github.com/"))
            assertFalse(url, computer.owns(url))
    }

    @Test fun findsTheVideoInASharedText() {
        assertEquals("https://youtu.be/jNQXAC9IVRw?si=a", ComputerLink.videoIn("Me at the zoo https://youtu.be/jNQXAC9IVRw?si=a"))
        assertNull(ComputerLink.videoIn("https://example.com/youtube.com/watch"))
        assertEquals("http://10.0.0.2:8000/app/#/add/https%3A%2F%2Fyoutu.be%2Fa", ComputerLink("http://10.0.0.2:8000", "tx_a").pageToAdd("https://youtu.be/a"))
    }
}
