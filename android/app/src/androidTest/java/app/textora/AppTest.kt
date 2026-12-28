package app.textora

import android.content.Context
import android.content.Intent
import android.os.Build
import android.util.Log
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.By
import androidx.test.uiautomator.BySelector
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.UiObject2
import androidx.test.uiautomator.Until
import java.io.File
import java.util.regex.Pattern
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.FixMethodOrder
import org.junit.Test
import org.junit.runner.RunWith
import org.junit.runners.MethodSorters

/** Uses the app like a person, with a real Textora. android/test/run.sh starts one and passes its link. */
@RunWith(AndroidJUnit4::class)
@FixMethodOrder(MethodSorters.NAME_ASCENDING)
class AppTest {
    private val arguments = InstrumentationRegistry.getArguments()
    private val device = UiDevice.getInstance(InstrumentationRegistry.getInstrumentation())
    private val context: Context = ApplicationProvider.getApplicationContext()

    private fun start(change: Intent.() -> Unit = {}) = context.startActivity(
        Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK).apply(change),
    )

    private fun picture(name: String) {
        device.waitForIdle(1500)
        Thread.sleep(1500)
        repeat(3) { if (device.takeScreenshot(File(context.getExternalFilesDir(null), "$name.png"))) return }
    }

    /** Waits long: an emulator without a graphics chip can take most of a minute to draw the tape machine. */
    private fun find(what: BySelector): UiObject2 {
        val start = System.currentTimeMillis()
        val end = start + 120_000
        var found = device.wait(Until.findObject(what), 2000)
        while (found == null && System.currentTimeMillis() < end) {
            closeWarnings()
            forgetScreen()
            found = device.wait(Until.findObject(what), 2000)
        }
        if (found == null) {
            picture("failed")
            device.dumpWindowHierarchy(File(context.getExternalFilesDir(null), "failed.xml"))
        }
        Log.i("AppTest", "${(System.currentTimeMillis() - start) / 1000} s for $what")
        assertNotNull("Not on the screen: $what", found)
        return found
    }

    /** Android keeps a copy of what is on the screen for tests. On a busy emulator that copy can stay old while the screen goes on. */
    private fun forgetScreen() {
        if (Build.VERSION.SDK_INT >= 34) InstrumentationRegistry.getInstrumentation().uiAutomation.clearCache()
    }

    /** A slow emulator can say that its home screen doesn't respond, on top of this app. */
    private fun closeWarnings() {
        val warning = device.findObject(text("isn't responding")) ?: return
        check(!warning.text.contains("Textora")) { warning.text }
        device.findObject(By.text("Wait"))?.click()
    }

    private fun text(part: String) = By.text(Pattern.compile(".*${Pattern.quote(part)}.*", Pattern.DOTALL or Pattern.CASE_INSENSITIVE))

    private fun scrollTo(what: BySelector): UiObject2 = lookFor(what) ?: find(what)

    /** Scrolls through the page once. */
    private fun lookFor(what: BySelector): UiObject2? {
        repeat(12) {
            device.findObject(what)?.let { return it }
            device.swipe(device.displayWidth / 2, device.displayHeight * 3 / 4, device.displayWidth / 2, device.displayHeight / 3, 25)
            Thread.sleep(400)
        }
        return null
    }

    /** Opens the app anew, like after it was closed. */
    private fun home() {
        start { addFlags(Intent.FLAG_ACTIVITY_CLEAR_TASK) }
        find(text("YouTube link"))
    }

    @Test fun a_connects() {
        start()
        find(text("Connect to your computer"))
        picture("1-connect")
        find(By.res(context.packageName, "link")).text = "hello"
        scrollTo(By.res(context.packageName, "open")).click()
        find(text("isn't a Textora link"))
        find(By.res(context.packageName, "link")).text = arguments.getString("link")
        scrollTo(By.res(context.packageName, "open")).click()
        find(text("Turn a video"))
        find(text("YouTube link"))
        picture("2-home")
    }

    @Test fun b_opensAVideoAndSavesItsText() {
        home()
        val video = text("Packets and routers")
        // Android's copy of the page can lack the list for good although it is on the screen. A new page gets a new copy
        val found = lookFor(video) ?: run {
            home()
            scrollTo(video)
        }
        found.click()
        find(text("cut into small packets"))
        picture("3-video")
        scrollTo(By.text("Download Text")).click()
        // Android's own window for choosing where to save
        find(By.pkg(Pattern.compile(".*documentsui")))
        picture("4-save")
        find(By.text(Pattern.compile("save", Pattern.CASE_INSENSITIVE))).click()
        find(text("cut into small packets"))
        device.pressBack()
        // Back at the place in the list where the video was opened
        find(text("Your videos"))
    }

    @Test fun c_takesALinkFromAnotherApp() {
        home()
        start { action = Intent.ACTION_SEND; type = "text/plain"; putExtra(Intent.EXTRA_TEXT, "Me at the zoo https://youtu.be/jNQXAC9IVRw") }
        find(text("youtu.be/jNQXAC9IVRw"))
        picture("5-shared")
    }

    @Test fun d_uploadsAVideoFromThePhone() {
        home()
        scrollTo(text("Choose a video file")).click()
        find(By.pkg(Pattern.compile(".*documentsui")))
        picture("6-choose")
        find(text("phone-video")).click()
        // Android's window shows the file's name too, and Textora shows it with ".mp4" until the whole file has arrived
        find(By.pkg(context.packageName).text("phone-video"))
        picture("7-uploaded")
        assertEquals(context.packageName, device.currentPackageName)
    }

    @Test fun e_opensOtherWebsitesInTheBrowser() {
        home()
        find(text("Developer")).click()
        find(text("Vonamala"))
        picture("8-developer")
        device.pressBack()
        find(text("Turn a video"))
    }
}
