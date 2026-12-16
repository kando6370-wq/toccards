package dev.kando.cardvault.app

import android.graphics.Bitmap
import android.media.ExifInterface
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import java.nio.FloatBuffer
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class ScanImageDecodeTest {
    @Test
    fun channelMasksKeepThresholdAndCandidateOffsetsWithoutFloatCopies() {
        val pixels = FloatBuffer.wrap(floatArrayOf(0.5f, 0.49f, 0f, 0f, 0f, 0f, 0f, 1f, 1f))
        assertArrayEquals(byteArrayOf(0x81.toByte(), 1), packScanMaskBits(pixels, 0.5))
    }

    @Test
    fun largePhotosAreSampledBeforeRotationAndCameraSizedPhotosKeepTheirCoordinates() {
        val cache = InstrumentationRegistry.getInstrumentation().targetContext.cacheDir
        val photo = File.createTempFile("scan-decode-", ".jpg", cache)
        try {
            ActivityScenario.launch(MainActivity::class.java).use { scenario ->
                for ((width, height, sample) in listOf(Triple(4096, 3072, 2), Triple(1280, 720, 1))) {
                    val source = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
                    try {
                        photo.outputStream().use { check(source.compress(Bitmap.CompressFormat.JPEG, 85, it)) }
                    } finally {
                        source.recycle()
                    }
                    ExifInterface(photo.path).apply {
                        setAttribute(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_ROTATE_90.toString())
                        saveAttributes()
                    }
                    val bytes = photo.readBytes()
                    scenario.onActivity { activity ->
                        val image = activity.decodeNormalized(bytes)
                        try {
                            assertEquals(height / sample, image.width)
                            assertEquals(width / sample, image.height)
                        } finally {
                            image.recycle()
                        }
                    }
                }
            }
        } finally {
            photo.delete()
        }
    }
}
