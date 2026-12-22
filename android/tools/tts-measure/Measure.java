import com.k2fsa.sherpa.onnx.*;
import java.util.*;

/**
 * Measures Kokoro on a phone, outside the app (the a5_test emulator is Android 5.1, which the app cannot be installed on).
 * args: modelDir modelFile threads sid chunk1 [chunk2 ...]  (prints one line per measurement)
 */
public class Measure {
  public static void main(String[] a) throws Exception {
    String dir = a[0], modelFile = a[1];
    int threads = Integer.parseInt(a[2]);
    int sid = Integer.parseInt(a[3]);
    List<String> texts = new ArrayList<>(Arrays.asList(a).subList(4, a.length));
    OfflineTtsKokoroModelConfig k = new OfflineTtsKokoroModelConfig(dir + "/" + modelFile, dir + "/voices.bin", dir + "/tokens.txt",
        dir + "/espeak-ng-data", dir + "/lexicon-us-en.txt," + dir + "/lexicon-zh.txt", "en-us", "", 1.0f);
    OfflineTtsModelConfig m = new OfflineTtsModelConfig(new OfflineTtsVitsModelConfig(), new OfflineTtsMatchaModelConfig(), k,
        new OfflineTtsZipVoiceModelConfig(), new OfflineTtsKittenModelConfig(), new OfflineTtsPocketModelConfig(), new OfflineTtsSupertonicModelConfig(),
        threads, false, "cpu");
    OfflineTtsConfig cfg = new OfflineTtsConfig(m, "", "", 1, 1.0f);
    long t0 = System.nanoTime();
    OfflineTts tts = new OfflineTts(null, cfg);
    System.out.println("LOAD ms=" + (System.nanoTime() - t0) / 1000000 + " rate=" + tts.sampleRate() + " speakers=" + tts.numSpeakers() + " threads=" + threads);
    for (String text : texts) {
      for (int run = 0; run < 6; run++) {
        final long start = System.nanoTime();
        final long[] first = {-1};
        final int[] total = {0};
        tts.generateWithCallback(text, sid, 1.0f, new kotlin.jvm.functions.Function1<float[], Integer>() {
          public Integer invoke(float[] s) {
            if (first[0] < 0) first[0] = (System.nanoTime() - start) / 1000000;
            total[0] += s.length;
            return 1;
          }
        });
        long all = (System.nanoTime() - start) / 1000000;
        System.out.println("GEN run=" + run + (run == 0 ? "(first ever for this text)" : "") + " first_ms=" + first[0] + " total_ms=" + all + " audio_ms=" + (total[0] * 1000L / tts.sampleRate()) + " text=[" + text + "]");
      }
    }
    tts.release();
  }
}
