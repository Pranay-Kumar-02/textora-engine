package app.textora

import android.content.Context
import android.content.Intent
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

    private fun find(what: BySelector, seconds: Long = 30): UiObject2 {
        val end = System.currentTimeMillis() + seconds * 1000
        var found = device.wait(Until.findObject(what), 2000)
        while (found == null && System.currentTimeMillis() < end) {
            closeWarnings()
            found = device.wait(Until.findObject(what), 2000)
        }
        if (found == null) {
            picture("failed")
            device.dumpWindowHierarchy(File(context.getExternalFilesDir(null), "failed.xml"))
        }
        assertNotNull("Not on the screen: $what", found)
        return found
    }

    /** A slow emulator can say that its home screen doesn't respond, on top of this app. */
    private fun closeWarnings() {
        val warning = device.findObject(text("isn't responding")) ?: return
        check(!warning.text.contains("Textora")) { warning.text }
        device.findObject(By.text("Wait"))?.click()
    }

    private fun text(part: String) = By.text(Pattern.compile(".*${Pattern.quote(part)}.*", Pattern.DOTALL or Pattern.CASE_INSENSITIVE))

    private fun scrollTo(what: BySelector): UiObject2 {
        repeat(12) {
            device.findObject(what)?.let { return it }
            device.swipe(device.displayWidth / 2, device.displayHeight * 3 / 4, device.displayWidth / 2, device.displayHeight / 3, 25)
            Thread.sleep(400)
        }
        return find(what, 5)
    }

    private fun home() {
        start()
        find(By.pkg(context.packageName))
        repeat(5) {
            if (device.wait(Until.hasObject(text("Turn a video")), 4000)) return
            device.pressBack()
        }
        find(text("Turn a video"))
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
        find(text("Turn a video"), 90)
        find(text("YouTube link"))
        picture("2-home")
    }

    @Test fun b_opensAVideoAndSavesItsText() {
        home()
        scrollTo(text("Packets and routers")).click()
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
        find(text("phone-video"), 60)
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
