#!/usr/bin/env bash
set -euo pipefail

# Run in the disposable official F-Droid container, never in the live checkout.
# shellcheck source=/dev/null
. /etc/profile.d/bsenv.sh
fdroid_tools=/home/vagrant/fdroidserver
git clone --quiet --depth 1 --branch 2.4.5 \
  https://gitlab.com/fdroid/fdroidserver.git "$fdroid_tools"
test "$(git -C "$fdroid_tools" rev-parse HEAD)" = 92229a9152a31d005503bac64d773551f0655494
export PATH="$fdroid_tools:$PATH" PYTHONPATH="$fdroid_tools:$fdroid_tools/examples"

mkdir -p /build/submission/{metadata,srclibs} /build/fdroid/{metadata,srclibs} /build/artifacts
curl -fL 'https://gitlab.com/fdroid/fdroiddata/-/archive/60211383fefd7e2891a1205a61a041896b149514/fdroiddata-60211383fefd7e2891a1205a61a041896b149514.tar.gz?path=config' \
  -o /tmp/fdroiddata-config.tar.gz
echo 'a4c7ce6b6baca8965eabcb16be6db866118759dd122752dff63dc18b14aa80bd  /tmp/fdroiddata-config.tar.gz' | sha256sum --check --strict
tar -xzf /tmp/fdroiddata-config.tar.gz --strip-components=1 -C /build/submission
# Preprod runs build the same recipe under the preprod application ID and config.
case ${CRYPTEX_APP_PROFILE:=production} in
production) app_id=com.cryptexindustries.vault artifact_base=cryptex-vault ;;
preprod) app_id=com.cryptexindustries.vault.preprod artifact_base=cryptex-vault-preprod ;;
*) echo "CRYPTEX_APP_PROFILE must be production or preprod" >&2; exit 1 ;;
esac
export CRYPTEX_APP_PROFILE app_id artifact_base
version_code=$(python3 - <<'PY'
import json
import os
import re
import shutil
from pathlib import Path
from ruamel.yaml import YAML

source = Path('/app')
submission = Path('/build/submission')
commit = os.environ['SOURCE_COMMIT']
assert re.fullmatch(r'[0-9a-f]{40}', commit), 'Expected the full source commit'
app = json.loads((source / 'mobile/app.json').read_text())['expo']
version = app['version']
code = int(os.environ.get('CRYPTEX_ANDROID_VERSION_CODE') or app['android']['versionCode'])
ref = os.environ['RELEASE_REF'].removeprefix('refs/tags/')
if ref.startswith('mobile-v'):
    assert ref == f'mobile-v{version}', 'Release tag and application version differ'
profile, app_id, base = os.environ['CRYPTEX_APP_PROFILE'], os.environ['app_id'], os.environ['artifact_base']
yaml = YAML()
metadata = yaml.load(source / 'mobile/fdroid/metadata/com.cryptexindustries.vault.yml')
abis = ['armeabi-v7a', 'arm64-v8a', 'x86', 'x86_64']
abi = os.environ['CRYPTEX_BUILD_ARCH']
assert abi in abis, 'Expected one reviewed Android ABI'
assert len(metadata['Builds']) == len(abis), 'Expected one build for each ABI'
for index, build in enumerate(metadata['Builds']):
    assert build['output'] == f'mobile/dist/cryptex-vault-fdroid-{abis[index]}-unsigned.apk', 'Wrong ABI build output'
    build.update({'commit': commit, 'versionName': version, 'versionCode': code * 10 + index + 1})
    build.pop('disable', None)
    if profile == 'preprod':
        build['output'] = f'mobile/dist/{base}-fdroid-{abis[index]}-unsigned.apk'
        for phase in ('prebuild', 'build'):
            build[phase].insert(0, f'export CRYPTEX_APP_PROFILE=preprod CRYPTEX_ANDROID_VERSION_CODE={code}')
if profile == 'preprod':
    metadata['AutoName'] = 'Cryptex Vault Preprod'
config_file = 'release-config.json' if profile == 'production' else 'prerelease-config.json'
config = (source / 'mobile' / config_file).read_bytes()
Path('/build/artifacts/release-config.json').write_bytes(config)
metadata.update({'CurrentVersion': version, 'CurrentVersionCode': code * 10 + len(abis)})
yaml.dump(metadata, submission / f'metadata/{app_id}.yml')
for srclib in metadata['Builds'][0]['srclibs']:
    name, revision = srclib.split('@')
    assert re.fullmatch(r'[0-9a-f]{40}', revision), 'Source library needs a full commit'
    definition = source / f'mobile/fdroid/srclibs/{name}.yml'
    if definition.exists():
        shutil.copyfile(definition, submission / f'srclibs/{name}.yml')
print(code * 10 + abis.index(abi) + 1)
PY
)

# Use the existing definitions from the same reviewed fdroiddata revision.
for name in esbuild skia OpenSSL; do
  curl -fL "https://gitlab.com/fdroid/fdroiddata/-/raw/60211383fefd7e2891a1205a61a041896b149514/srclibs/$name.yml" \
    -o "/build/submission/srclibs/$name.yml"
done
cd /build/submission/srclibs
sha256sum --check --strict <<'CHECKSUMS'
bf4763068e614bdf727c0f963269479283826bf497fc61370dc7edb629eb6b2e  esbuild.yml
88caff16994ed6690e87523ad60b048cf31b601867974b08fae90c352c3a240e  skia.yml
92b7f3115e81ab7a6dfc2316b2addff37891629e52c5c62e3c664191bccdd9fb  OpenSSL.yml
CHECKSUMS

cd /build/submission
fdroid readmeta
fdroid rewritemeta "$app_id"
python3 - <<'PY'
import os
from pathlib import Path
path = Path(f'metadata/{os.environ["app_id"]}.yml')
path.write_text('\n'.join(line.rstrip() for line in path.read_text().splitlines()) + '\n')
PY
fdroid lint "$app_id"
cp metadata/*.yml /build/fdroid/metadata/
cp srclibs/*.yml /build/fdroid/srclibs/
# Only new definitions belong in the submission merge request.
rm srclibs/{esbuild,skia,OpenSSL}.yml
mv config /build/fdroid/

# The reference APK is published after local signing. Keep its URL in the
# submission; omit it only from this unsigned bootstrap build's temporary copy.
python3 - <<'PY'
import os
from pathlib import Path
from ruamel.yaml import YAML
path = Path(f'/build/fdroid/metadata/{os.environ["app_id"]}.yml')
yaml = YAML()
metadata = yaml.load(path)
metadata.pop('Binaries')
yaml.dump(metadata, path)
PY

# The container provides sdkmanager; the recipe installs the remaining pinned
# toolchains through its sudo phase. --on-server executes that phase, then
# removes sudo before preparing, scanning and compiling the application.
sdkmanager --sdk_root="$ANDROID_HOME" 'ndk;27.1.12297006'
cd /build/fdroid
fdroid fetchsrclibs "$app_id:$version_code"
# The same Gradle download settings as the smoke and Play jobs.
mkdir -p /home/vagrant/.gradle/init.d
cp /app/mobile/scripts/maven-central-mirror.gradle /home/vagrant/.gradle/init.d/
printf '%s\n' \
  systemProp.org.gradle.internal.repository.max.tentatives=8 \
  systemProp.org.gradle.internal.repository.initial.backoff=2000 \
  org.gradle.logging.level=info \
  >> /home/vagrant/.gradle/gradle.properties
chown -R vagrant:vagrant /build "$fdroid_tools" "$ANDROID_HOME" /home/vagrant/.gradle
sudo -H --user vagrant --preserve-env=PATH,PYTHONPATH,ANDROID_HOME \
  "$fdroid_tools/fdroid" build --on-server --verbose --scan-binary --no-tarball \
  "$app_id:$version_code" 2>&1 | tee build.log

cp "build/$app_id/mobile/dist/$artifact_base-fdroid-$CRYPTEX_BUILD_ARCH-unsigned.apk"{,.json} /build/artifacts/
cp "build/$app_id/mobile/dist/fdroid-build/skia/skia-source-build.json" \
  "/build/artifacts/skia-source-build-$CRYPTEX_BUILD_ARCH.json"
python3 - <<'PY'
import json
import os
from pathlib import Path
metadata = json.loads(Path(f'/build/artifacts/{os.environ["artifact_base"]}-fdroid-{os.environ["CRYPTEX_BUILD_ARCH"]}-unsigned.apk.json').read_text())
assert metadata['sourceRevision'] == {'commit': os.environ['SOURCE_COMMIT'], 'dirty': False}, 'Build must identify the complete clean release source'
PY
cd /build/artifacts
sha256sum -- *.apk release-config.json > "SHA256SUMS-$CRYPTEX_BUILD_ARCH"
