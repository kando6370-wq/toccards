package dev.kando.cardvault.app

import ai.onnxruntime.OnnxTensor
import ai.onnxruntime.OnnxValue
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtSession
import android.content.Context
import android.os.Handler
import android.os.Looper
import io.flutter.plugin.common.BinaryMessenger
import io.flutter.plugin.common.MethodChannel
import java.nio.FloatBuffer
import java.util.concurrent.Executors

class ScanModelRuntime(
    private val context: Context,
    messenger: BinaryMessenger,
) : AutoCloseable {
    private val executor = Executors.newSingleThreadExecutor()
    private val mainHandler = Handler(Looper.getMainLooper())
    private val environment = OrtEnvironment.getEnvironment()
    private var detectionSession: OrtSession? = null

    init {
        MethodChannel(messenger, CHANNEL).setMethodCallHandler { call, result ->
            if (call.method != "runDetection") {
                result.notImplemented()
                return@setMethodCallHandler
            }
            val tensor = call.argument<FloatArray>("tensor")
            val threshold = call.argument<Double>("mask_threshold")
            if (tensor == null || threshold == null) {
                result.error("invalid_model_input", "A tensor and mask threshold are required.", null)
                return@setMethodCallHandler
            }
            executor.execute {
                try {
                    val output = runDetection(tensor, threshold)
                    mainHandler.post { result.success(output) }
                } catch (error: Throwable) {
                    mainHandler.post {
                        result.error(
                            "scan_model_runtime_failed",
                            error.message ?: "The on-device model could not run.",
                            null,
                        )
                    }
                }
            }
        }
    }

    private fun runDetection(tensor: FloatArray, threshold: Double): Map<String, Any> {
        require(tensor.size == DETECTION_ELEMENTS) { "Invalid detection tensor size." }
        val session = detectionSession ?: createSession(DETECTION_MODEL).also {
            detectionSession = it
        }
        OnnxTensor.createTensor(
            environment,
            FloatBuffer.wrap(tensor),
            longArrayOf(1, 3, 640, 640),
        ).use { input ->
            session.run(mapOf("input" to input)).use { outputs ->
                val detections = outputs.get("dets").orElseThrow()
                val masks = outputs.get("masks").orElseThrow() as OnnxTensor
                // getFloatBuffer copies the entire ORT tensor onto the Java heap.
                // Leave at least half the heap for the camera, OCR and channel buffers.
                check(masks.info.numElements * Float.SIZE_BYTES <= Runtime.getRuntime().maxMemory() / 2) {
                    "Keep one card fully visible inside the frame and try again."
                }
                return mapOf(
                    "dets" to floatValues(detections),
                    "dets_shape" to shape(detections),
                    "mask_bits" to packScanMaskBits(masks.floatBuffer, threshold),
                    "masks_shape" to shape(masks),
                )
            }
        }
    }

    private fun createSession(assetPath: String): OrtSession {
        val model = context.assets.open(assetPath).use { it.readBytes() }
        return OrtSession.SessionOptions().use { options ->
            options.addCPU(true)
            environment.createSession(model, options)
        }
    }

    private fun floatValues(value: OnnxValue): FloatArray {
        require(value is OnnxTensor) { "Expected a tensor output." }
        val buffer = value.floatBuffer.duplicate()
        val result = FloatArray(buffer.remaining())
        buffer.get(result)
        return result
    }

    private fun shape(value: OnnxValue): List<Int> {
        require(value is OnnxTensor) { "Expected a tensor output." }
        return value.info.shape.map { dimension -> Math.toIntExact(dimension) }
    }

    override fun close() {
        executor.shutdown()
        detectionSession?.close()
    }

    private companion object {
        const val CHANNEL = "com.cardai.tcg/scan-model-runtime"
        const val DETECTION_MODEL = "models/rtmdet_ins_tiny_card_640_fp16.ort"
        const val DETECTION_ELEMENTS = 3 * 640 * 640
    }
}

// Dart only tests each pixel against this threshold. Pack every candidate before
// MethodChannel makes its serialization copies, including masks after the best score.
internal fun packScanMaskBits(values: FloatBuffer, threshold: Double): ByteArray {
    val bits = ByteArray((values.remaining() + 7) / 8)
    for (index in bits.indices) {
        var byte = 0
        for (bit in 0 until minOf(8, values.remaining())) {
            if (values.get() >= threshold) byte = byte or (1 shl bit)
        }
        bits[index] = byte.toByte()
    }
    return bits
}
