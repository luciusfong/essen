#!/usr/bin/env bash
# Build Essentials-Reader.apk without Gradle, using Ubuntu's packaged Android tools:
#   sudo apt-get install aapt apksigner zipalign android-sdk-platform-23 dalvik-exchange
set -euo pipefail
cd "$(dirname "$0")"
ROOT=..
SDK=/usr/lib/android-sdk/platforms/android-23/android.jar
B=build
rm -rf "$B" && mkdir -p "$B/gen" "$B/classes" "$B/assets/www" "$B/res/drawable-xxhdpi" "$B/res/drawable-mdpi"

# web app + list, bundled as assets
cp "$ROOT"/reader/index.html "$ROOT"/reader/app.js "$ROOT"/reader/style.css "$B/assets/www/"
mkdir -p "$B/assets/www/pdf" && cp "$ROOT"/reader/pdf/* "$B/assets/www/pdf/"
cp "$ROOT"/essentials.txt "$B/assets/www/"

# launcher icon from the desktop app's icon
python3 - "$ROOT/app.ico" "$B/res" <<'PY'
import sys
from PIL import Image
im = Image.open(sys.argv[1]); im.size = max(im.ico.sizes()); im = im.convert("RGBA")
for d, px in (("drawable-mdpi", 48), ("drawable-xxhdpi", 144)):
    im.resize((px, px), Image.LANCZOS).save("%s/%s/ic_launcher.png" % (sys.argv[2], d))
PY

aapt package -f -m -J "$B/gen" -M AndroidManifest.xml -S "$B/res" -I "$SDK"
javac -nowarn -Xlint:-options -source 8 -target 8 -bootclasspath "$SDK" -classpath "$SDK" -d "$B/classes" \
      $(find src "$B/gen" -name '*.java')
dalvik-exchange --dex --output="$B/classes.dex" "$B/classes"
aapt package -f -M AndroidManifest.xml -S "$B/res" -A "$B/assets" -I "$SDK" -F "$B/unsigned.apk"
(cd "$B" && aapt add unsigned.apk classes.dex >/dev/null)
zipalign -f 4 "$B/unsigned.apk" "$B/aligned.apk"

KS=essentials.keystore            # keep this file: updates must be signed with the same key
[ -f "$KS" ] || keytool -genkeypair -keystore "$KS" -storepass essentials -keypass essentials \
    -alias essentials -keyalg RSA -keysize 2048 -validity 10000 -dname "CN=Essentials Reader" >/dev/null 2>&1
apksigner sign --ks "$KS" --ks-pass pass:essentials --key-pass pass:essentials \
    --out "$ROOT/Essentials-Reader.apk" "$B/aligned.apk"
apksigner verify "$ROOT/Essentials-Reader.apk" && echo "Built $ROOT/Essentials-Reader.apk"
