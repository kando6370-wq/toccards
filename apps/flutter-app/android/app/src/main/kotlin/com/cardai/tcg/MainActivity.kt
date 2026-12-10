package dev.kando.cardvault.app

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Matrix
import android.graphics.Paint
import android.media.ExifInterface
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.Base64
import androidx.core.view.WindowCompat
import com.google.android.play.core.integrity.IntegrityManagerFactory
import com.google.android.play.core.integrity.StandardIntegrityManager
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodCall
import io.flutter.plugin.common.MethodChannel
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.util.concurrent.Executors
import java.security.MessageDigest
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min

class MainActivity : FlutterActivity() {
    private val imageExecutor = Executors.newSingleThreadExecutor()
    private val mainHandler = Handler(Looper.getMainLooper())
    private var scanModelRuntime: ScanModelRuntime? = null
    private val integrityManager by lazy {
        IntegrityManagerFactory.createStandard(applicationContext)
    }
    private var integrityProvider: StandardIntegrityManager.StandardIntegrityTokenProvider? = null
    private var integrityProjectNumber: Long? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // FlutterActivity sets its system bar defaults while creating the view.
        WindowCompat.enableEdgeToEdge(window)
    }

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        scanModelRuntime = ScanModelRuntime(
            applicationContext,
            flutterEngine.dartExecutor.binaryMessenger,
        )
        MethodChannel(
            flutterEngine.dartExecutor.binaryMessenger,
            "com.cardai.tcg/scan-image-processor",
        ).setMethodCallHandler { call, result ->
            when (call.method) {
                "prepareDetection", "rectifyCard", "cropViewfinder", "prepareFallbackCard" -> imageExecutor.execute {
                    try {
                        val value = when (call.method) {
                            "prepareDetection" -> prepareDetection(call)
                            "rectifyCard" -> rectifyCard(call)
                            "cropViewfinder" -> cropViewfinder(call)
                            else -> prepareFallbackCard(call)
                        }
                        mainHandler.post { result.success(value) }
                    } catch (error: Throwable) {
                        mainHandler.post {
                            result.error(
                                "scan_image_processing_failed",
                                error.message ?: "The image could not be processed.",
                                null,
                            )
                        }
                    }
                }
                else -> result.notImplemented()
            }
        }
        MethodChannel(
            flutterEngine.dartExecutor.binaryMessenger,
            "dev.kando.cardvault/play-integrity",
        ).setMethodCallHandler { call, result ->
            if (call.method != "requestStandardIntegrityToken") {
                result.notImplemented()
                return@setMethodCallHandler
            }
            requestStandardIntegrityToken(call, result)
        }
    }

    private fun requestStandardIntegrityToken(call: MethodCall, result: MethodChannel.Result) {
        val projectNumber = call.argument<String>("cloud_project_number")?.toLongOrNull()
        val requestPayload = call.argument<String>("request_payload")
        if (projectNumber == null || projectNumber <= 0 || requestPayload.isNullOrEmpty()) {
            result.error(
                "play_integrity_invalid_request",
                "Cloud project number and request payload are required.",
                null,
            )
            return
        }
        val requestHash = Base64.encodeToString(
            MessageDigest.getInstance("SHA-256")
                .digest(requestPayload.toByteArray(Charsets.UTF_8)),
            Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING,
        )
        val cachedProvider = integrityProvider
        if (cachedProvider != null && integrityProjectNumber == projectNumber) {
            requestIntegrityToken(cachedProvider, requestHash, result)
            return
        }
        integrityManager.prepareIntegrityToken(
            StandardIntegrityManager.PrepareIntegrityTokenRequest.builder()
                .setCloudProjectNumber(projectNumber)
                .build(),
        ).addOnSuccessListener { provider ->
            integrityProvider = provider
            integrityProjectNumber = projectNumber
            requestIntegrityToken(provider, requestHash, result)
        }.addOnFailureListener { error ->
            result.error(
                "play_integrity_prepare_failed",
                error.message ?: "Unable to prepare Play Integrity.",
                null,
            )
        }
    }

    private fun requestIntegrityToken(
        provider: StandardIntegrityManager.StandardIntegrityTokenProvider,
        requestHash: String,
        result: MethodChannel.Result,
    ) {
        provider.request(
            StandardIntegrityManager.StandardIntegrityTokenRequest.builder()
                .setRequestHash(requestHash)
                .build(),
        ).addOnSuccessListener { response ->
            result.success(mapOf("integrity_token" to response.token()))
        }.addOnFailureListener { error ->
            integrityProvider = null
            integrityProjectNumber = null
            result.error(
                "play_integrity_request_failed",
                error.message ?: "Unable to verify this Android installation.",
                null,
            )
        }
    }

    override fun onDestroy() {
        scanModelRuntime?.close()
        scanModelRuntime = null
        imageExecutor.shutdown()
        super.onDestroy()
    }

    private fun prepareDetection(call: MethodCall): Map<String, Any> {
        val bytes = call.argument<ByteArray>("image")
            ?: throw IllegalArgumentException("Image bytes are required.")
        val maximumSize = call.argument<Int>("maximum_size")
            ?: throw IllegalArgumentException("Maximum size is required.")
        require(maximumSize > 0) { "Maximum size must be positive." }

        val source = decodeNormalized(bytes)
        try {
            val scale = min(maximumSize.toDouble() / source.width, maximumSize.toDouble() / source.height)
            val resizedWidth = max(1, min(maximumSize, Math.rint(source.width * scale).toInt()))
            val resizedHeight = max(1, min(maximumSize, Math.rint(source.height * scale).toInt()))
            val pixels = IntArray(source.width * source.height)
            source.getPixels(pixels, 0, source.width, 0, 0, source.width, source.height)
            return mapOf(
                "source_width" to source.width,
                "source_height" to source.height,
                "resized_width" to resizedWidth,
                "resized_height" to resizedHeight,
                "rgb_bytes" to OpenCvLinearRgbScaler.resizeArgb(
                    pixels,
                    source.width,
                    source.height,
                    resizedWidth,
                    resizedHeight,
                ),
            )
        } finally {
            source.recycle()
        }
    }

    private fun cropViewfinder(call: MethodCall): ByteArray {
        val bytes = call.argument<ByteArray>("image")
            ?: throw IllegalArgumentException("Image bytes are required.")
        val frame = call.argument<List<Number>>("frame")
            ?: throw IllegalArgumentException("Viewfinder bounds are required.")
        val previewWidth = call.argument<Double>("preview_width")
            ?: throw IllegalArgumentException("Preview width is required.")
        val previewHeight = call.argument<Double>("preview_height")
            ?: throw IllegalArgumentException("Preview height is required.")
        val jpegQuality = call.argument<Int>("jpeg_quality") ?: 85
        require(frame.size == 4 && frame.all { it.toDouble().isFinite() }) {
            "Invalid viewfinder bounds."
        }
        val left = frame[0].toDouble()
        val top = frame[1].toDouble()
        val right = frame[2].toDouble()
        val bottom = frame[3].toDouble()
        require(left >= 0 && top >= 0 && right <= 1 && bottom <= 1 &&
            left < right && top < bottom && previewWidth.isFinite() &&
            previewHeight.isFinite() && previewWidth > 0 && previewHeight > 0) {
            "Invalid viewfinder bounds."
        }

        val source = decodeNormalized(bytes)
        try {
            val previewAspect = previewWidth / previewHeight
            val visibleWidth = min(source.width.toDouble(), source.height * previewAspect)
            val visibleHeight = min(source.height.toDouble(), source.width / previewAspect)
            val visibleLeft = (source.width - visibleWidth) / 2
            val visibleTop = (source.height - visibleHeight) / 2
            val x1 = floor(visibleLeft + visibleWidth * left).toInt().coerceIn(0, source.width)
            val y1 = floor(visibleTop + visibleHeight * top).toInt().coerceIn(0, source.height)
            val x2 = ceil(visibleLeft + visibleWidth * right).toInt().coerceIn(0, source.width)
            val y2 = ceil(visibleTop + visibleHeight * bottom).toInt().coerceIn(0, source.height)
            require(x2 > x1 && y2 > y1) { "The viewfinder crop is empty." }
            val crop = Bitmap.createBitmap(source, x1, y1, x2 - x1, y2 - y1)
            try {
                val encoded = ByteArrayOutputStream()
                check(crop.compress(Bitmap.CompressFormat.JPEG, jpegQuality, encoded)) {
                    "The viewfinder crop could not be encoded."
                }
                return encoded.toByteArray()
            } finally {
                if (crop !== source) crop.recycle()
            }
        } finally {
            source.recycle()
        }
    }

    private fun prepareFallbackCard(call: MethodCall): Map<String, Any> {
        val bytes = call.argument<ByteArray>("image")
            ?: throw IllegalArgumentException("Image bytes are required.")
        val cardWidth = call.argument<Int>("card_width")
            ?: throw IllegalArgumentException("Card width is required.")
        val cardHeight = call.argument<Int>("card_height")
            ?: throw IllegalArgumentException("Card height is required.")
        val jpegQuality = call.argument<Int>("jpeg_quality") ?: 85
        require(cardWidth > 0 && cardHeight > 0) {
            "Image dimensions must be positive."
        }
        val source = decodeNormalized(bytes)
        try {
            val card = Bitmap.createScaledBitmap(source, cardWidth, cardHeight, true)
            try {
                val encoded = ByteArrayOutputStream()
                check(card.compress(Bitmap.CompressFormat.JPEG, jpegQuality, encoded)) {
                    "The camera crop could not be encoded."
                }
                return mapOf(
                    "card_image_bytes" to encoded.toByteArray(),
                    "card_rgb_bytes" to rgbBytes(card),
                )
            } finally {
                if (card !== source) card.recycle()
            }
        } finally {
            source.recycle()
        }
    }

    private fun rectifyCard(call: MethodCall): Map<String, Any> {
        val bytes = call.argument<ByteArray>("image")
            ?: throw IllegalArgumentException("Image bytes are required.")
        val cornerValues = call.argument<List<Number>>("corners")
            ?: throw IllegalArgumentException("Card corners are required.")
        val cardWidth = call.argument<Int>("card_width")
            ?: throw IllegalArgumentException("Card width is required.")
        val cardHeight = call.argument<Int>("card_height")
            ?: throw IllegalArgumentException("Card height is required.")
        val jpegQuality = call.argument<Int>("jpeg_quality") ?: 85
        require(cornerValues.size == 8) { "Exactly four card corners are required." }
        require(cornerValues.all { it.toDouble().isFinite() }) {
            "Card corners must be finite."
        }
        require(cardWidth > 0 && cardHeight > 0) {
            "Image dimensions must be positive."
        }

        val source = decodeNormalized(bytes)
        try {
            val card = Bitmap.createBitmap(cardWidth, cardHeight, Bitmap.Config.ARGB_8888)
            try {
                val sourcePoints = FloatArray(8) { cornerValues[it].toFloat() }
                val destinationPoints = floatArrayOf(
                    0f,
                    0f,
                    (cardWidth - 1).toFloat(),
                    0f,
                    (cardWidth - 1).toFloat(),
                    (cardHeight - 1).toFloat(),
                    0f,
                    (cardHeight - 1).toFloat(),
                )
                val transform = Matrix()
                check(transform.setPolyToPoly(sourcePoints, 0, destinationPoints, 0, 4)) {
                    "The detected card corners cannot be transformed."
                }
                val paint = Paint(
                    Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG or Paint.DITHER_FLAG,
                )
                Canvas(card).drawBitmap(source, transform, paint)

                val encoded = ByteArrayOutputStream()
                check(card.compress(Bitmap.CompressFormat.JPEG, jpegQuality, encoded)) {
                    "The corrected card image could not be encoded."
                }
                return mapOf(
                    "card_image_bytes" to encoded.toByteArray(),
                    "card_rgb_bytes" to rgbBytes(card),
                )
            } finally {
                card.recycle()
            }
        } finally {
            source.recycle()
        }
    }

    internal fun decodeNormalized(bytes: ByteArray): Bitmap {
        val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)
        require(options.outWidth > 0 && options.outHeight > 0) { "The selected image is invalid." }
        // Use the same sampled coordinates for detection, EXIF rotation and rectification.
        val longestEdge = max(options.outWidth, options.outHeight)
        options.inSampleSize = 1
        while (longestEdge > 2048L * options.inSampleSize) options.inSampleSize *= 2
        options.inJustDecodeBounds = false
        val decoded = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)
            ?: throw IllegalArgumentException("The selected image is invalid.")
        val orientation = try {
            ExifInterface(ByteArrayInputStream(bytes)).getAttributeInt(
                ExifInterface.TAG_ORIENTATION,
                ExifInterface.ORIENTATION_NORMAL,
            )
        } catch (_: Throwable) {
            ExifInterface.ORIENTATION_NORMAL
        }
        val transform = Matrix()
        when (orientation) {
            ExifInterface.ORIENTATION_FLIP_HORIZONTAL -> transform.setScale(-1f, 1f)
            ExifInterface.ORIENTATION_ROTATE_180 -> transform.setRotate(180f)
            ExifInterface.ORIENTATION_FLIP_VERTICAL -> {
                transform.setRotate(180f)
                transform.postScale(-1f, 1f)
            }
            ExifInterface.ORIENTATION_TRANSPOSE -> {
                transform.setRotate(90f)
                transform.postScale(-1f, 1f)
            }
            ExifInterface.ORIENTATION_ROTATE_90 -> transform.setRotate(90f)
            ExifInterface.ORIENTATION_TRANSVERSE -> {
                transform.setRotate(-90f)
                transform.postScale(-1f, 1f)
            }
            ExifInterface.ORIENTATION_ROTATE_270 -> transform.setRotate(-90f)
        }
        if (transform.isIdentity) return decoded
        return try {
            Bitmap.createBitmap(decoded, 0, 0, decoded.width, decoded.height, transform, true)
        } finally {
            decoded.recycle()
        }
    }

    private fun rgbBytes(bitmap: Bitmap): ByteArray {
        val pixels = IntArray(bitmap.width * bitmap.height)
        bitmap.getPixels(pixels, 0, bitmap.width, 0, 0, bitmap.width, bitmap.height)
        val result = ByteArray(pixels.size * 3)
        for (index in pixels.indices) {
            val color = pixels[index]
            val offset = index * 3
            result[offset] = ((color ushr 16) and 0xff).toByte()
            result[offset + 1] = ((color ushr 8) and 0xff).toByte()
            result[offset + 2] = (color and 0xff).toByte()
        }
        return result
    }
}
