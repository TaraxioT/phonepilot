package pb.app

import android.graphics.Bitmap
import com.google.android.gms.tasks.Tasks
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.latin.TextRecognizerOptions
import pb.core.Normalize
import pb.core.OcrBox
import java.util.concurrent.TimeUnit

/** On-device OCR with ML Kit Text Recognition v2 (Latin, bundled model). One box per text line. */
object OcrRunner {
    private val recognizer by lazy { TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS) }

    /** Blocking; call off the main thread. Boxes are normalized to [bitmap]'s size. */
    fun run(bitmap: Bitmap): List<OcrBox> {
        val text = Tasks.await(recognizer.process(InputImage.fromBitmap(bitmap, 0)), 10, TimeUnit.SECONDS)
        return text.textBlocks.flatMap { block ->
            block.lines.mapNotNull { line ->
                val r = line.boundingBox ?: return@mapNotNull null
                Normalize.ocrBox(line.text, r.left, r.top, r.right, r.bottom, bitmap.width, bitmap.height, line.confidence)
            }
        }
    }
}
