import java.io.InputStream;
import java.nio.file.*;
import java.util.*;

/**
 * Browser entry point for TripleA under CheerpJ.
 * Installs bundled map zips (served from the web app folder) into the user's
 * TripleA maps folder on first run, then starts the normal TripleA client.
 * TripleA itself unzips them on startup.
 */
public class WebLauncher {
  public static void main(String[] args) throws Exception {
    String mapsSrc = System.getProperty("triplea.web.maps", "/app/maps");
    String list = System.getProperty("triplea.web.mapList", "");
    Path home = Path.of(System.getProperty("user.home"));
    Path root = Files.exists(home.resolve("Documents").resolve("triplea"))
        ? home.resolve("Documents").resolve("triplea") : home.resolve("triplea");
    Path mapsDir = root.resolve("downloadedMaps");
    Files.createDirectories(mapsDir);
    for (String name : list.split(",")) {
      name = name.trim();
      if (name.isEmpty()) continue;
      Path marker = mapsDir.resolve(".web-installed-" + name);
      if (Files.exists(marker)) continue;
      Path src = Path.of(mapsSrc, name + ".zip");
      System.out.println("[web] installing map " + name);
      try (InputStream in = Files.newInputStream(src)) {
        Files.copy(in, mapsDir.resolve(name + ".zip"), StandardCopyOption.REPLACE_EXISTING);
        Files.writeString(marker, "1");
      } catch (Exception e) {
        System.out.println("[web] failed to install map " + name + ": " + e);
      }
    }
    // The browser can't reach TripleA's map server: skip the map-update and tutorial-download prompts.
    try {
      java.util.prefs.Preferences prefs =
          java.util.prefs.Preferences.userRoot().node("/games/strategy/triplea/settings");
      prefs.put("TRIPLEA_LAST_CHECK_FOR_MAP_UPDATES_EPOCH_MILLI", String.valueOf(4102444800000L));
      prefs.put("TRIPLEA_PROMPT_TO_DOWNLOAD_TUTORIAL_MAP", "false");
      prefs.flush();
    } catch (Exception e) {
      System.out.println("[web] could not preset preferences: " + e);
    }
    Class.forName("org.triplea.game.client.HeadedGameRunner")
        .getMethod("main", String[].class)
        .invoke(null, (Object) args);
  }
}
