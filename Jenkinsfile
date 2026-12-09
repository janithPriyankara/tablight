// Commands run directly inside the existing Jenkins node/container.
def workspaceStarted = false
// main's workspace is the shared dependency source: kept between builds, and its node_modules seeds every other build.
// Every other build (pull requests, tags) runs in a throwaway workspace, emptied before checkout and deleted at the end.
// The plain (non-multibranch) job has no BRANCH_NAME and keeps its own workspace like main.
def keepsWorkspace() {
    return !env.BRANCH_NAME || env.BRANCH_NAME == 'main'
}
// True when the cron trigger started this build.
def isNightly() {
    return !currentBuild.getBuildCauses('hudson.triggers.TimerTrigger$TimerTriggerCause').isEmpty()
}
// A release: a build of a pushed tag like v1.2.3 (multibranch job with tag discovery).
def isRelease() {
    return env.TAG_NAME ==~ /v\d+\.\d+\.\d+/ || isButtonRelease()
}
// A release started from Jenkins: Build with Parameters on main with RELEASE = patch, minor or major.
def isButtonRelease() {
    return env.BRANCH_NAME == 'main' && (params.RELEASE ?: 'none') in ['patch', 'minor', 'major']
}
// Shows this build on the commit in GitHub (✓ / ✗ / pending), using the job's GitHub credential.
// Best effort: a GitHub outage or a token without status rights never fails the build.
def githubStatus(String state, String description) {
    if (!env.GIT_COMMIT) return
    withCredentials([usernamePassword(credentialsId: 'dcc58858-b705-437a-adac-d64dd39c12a3',
            usernameVariable: 'GH_USER', passwordVariable: 'GH_TOKEN')]) {
        withEnv(["GH_STATE=${state}", "GH_DESC=${description}"]) {
            sh '''
                code=$(curl -s -o /dev/null -w '%{http_code}' -X POST \
                    -H "Authorization: Bearer $GH_TOKEN" -H "Accept: application/vnd.github+json" \
                    "https://api.github.com/repos/janithPriyankara/tablight/statuses/$GIT_COMMIT" \
                    -d "{\\"state\\":\\"$GH_STATE\\",\\"context\\":\\"jenkins/tablight\\",\\"description\\":\\"$GH_DESC\\",\\"target_url\\":\\"$BUILD_URL\\"}" || true)
                echo "GitHub commit status $GH_STATE: HTTP $code"
            '''
        }
    }
}

pipeline {
    agent any
    tools {
        nodejs 'nodejs22.23.5'
    }
    options {
        skipDefaultCheckout(true)
        disableConcurrentBuilds()
        timeout(time: 60, unit: 'MINUTES')
        // Two builds of history (logs, reports, artifacts) per job and branch: the server's disk is small. Releases
        // keep their ZIP, SBOM and checksums on GitHub, so nothing is lost when Jenkins drops an old build.
        buildDiscarder(logRotator(numToKeepStr: '2', artifactNumToKeepStr: '2'))
    }
    triggers {
        // Pushes, PRs and tags arrive through the multibranch job's GitHub webhook (/github-webhook/).
        // Nightly, main only: every check again, with the 200-tab performance check.
        cron(env.BRANCH_NAME == 'main' ? 'H 2 * * *' : '')
    }
    parameters {
        choice(name: 'RELEASE', choices: ['none', 'patch', 'minor', 'major'],
            description: 'main only: run every check, bump the version (patch 1.0.1→1.0.2, minor →1.1.0, major →2.0.0), push the commit and tag, and publish a GitHub release. With none, the release steps run as a dry run (patch).')
        string(name: 'PERF_TABS', defaultValue: '100',
            description: 'Tabs the @perf test asks for (the nightly build asks for 200). It opens fewer, in windows of 25, when the free memory has no room for them; the log says how many.')
        string(name: 'E2E_WORKERS', defaultValue: '2',
            description: 'How many browser test files run at once (each starts its own Chromium). The @perf test always runs alone afterwards.')
    }
    environment {
        CI = 'true'
        npm_config_cache = '/tmp/tablight-npm-cache'
        PLAYWRIGHT_BROWSERS_PATH = '/tmp/tablight-browsers'
        MODEL_CACHE = '/tmp/tablight-model-cache'
        PLAYWRIGHT_JUNIT_OUTPUT_FILE = 'reports/e2e.xml'
    }
    stages {
        stage('Checkout') {
            steps {
                script {
                    // A throwaway workspace starts empty, even if an earlier build of it was killed before cleanup.
                    if (!keepsWorkspace()) deleteDir()
                    workspaceStarted = true
                    env.GIT_COMMIT = checkout(scm).GIT_COMMIT
                    githubStatus('pending', "Build #${env.BUILD_NUMBER} running")
                }
                // Prevent old ZIPs, reports or downloaded assets from masking a failure: remove everything
                // git does not track, except node_modules (Install dependencies decides whether it is current).
                sh 'git clean -ffdx -e node_modules'
                sh 'node --version && npm --version && mkdir -p reports'
            }
        }
        stage('Install dependencies') {
            environment {
                MAIN_WORKSPACE = "${env.JENKINS_HOME}/jobs/tablight-cicd/branches/main/workspace"
            }
            steps {
                // The stamp (lockfile hash + Node version) is written last, after a complete install, so a broken,
                // partial or in-progress install never has one and is never reused.
                //   1. This workspace's node_modules matches the lockfile (main, plain job): nothing to do.
                //   2. Another build whose lockfile matches main's: hard-link main's node_modules (cp -al: no download,
                //      next to no disk, seconds). npm and the build replace files rather than edit them, and the stamp
                //      is removed before it is rewritten, so nothing here can change main's copies. main's stamp is
                //      read again after the copy: if main reinstalled meanwhile, the copy is discarded.
                //   3. Otherwise (a changed lockfile, e.g. a Dependabot PR, or main not installed yet): npm ci.
                sh '''
                    set -eu
                    want="$(sha256sum package-lock.json | cut -c1-64) $(node --version)"
                    stamp() { cat "$1/node_modules/.tablight-lock" 2>/dev/null || true; }
                    if [ -d node_modules ] && [ "$(stamp .)" = "$want" ]; then
                        echo "node_modules is current for this lockfile; skipping npm ci"
                        exit 0
                    fi
                    rm -rf node_modules
                    if [ "$(pwd -P)" != "$(cd "$MAIN_WORKSPACE" 2>/dev/null && pwd -P)" ] && [ "$(stamp "$MAIN_WORKSPACE")" = "$want" ]; then
                        cp -al "$MAIN_WORKSPACE/node_modules" node_modules
                        if [ "$(stamp "$MAIN_WORKSPACE")" = "$want" ]; then
                            rm -rf node_modules/.vite node_modules/.cache
                            rm -f node_modules/.tablight-lock
                            echo "$want" > node_modules/.tablight-lock
                            echo "node_modules hard-linked from main's workspace (same lockfile); skipping npm ci"
                            exit 0
                        fi
                        echo "main's node_modules changed during the copy; installing instead"
                        rm -rf node_modules
                    fi
                    npm ci --no-audit --no-fund
                    rm -f node_modules/.tablight-lock
                    echo "$want" > node_modules/.tablight-lock
                '''
            }
        }
        // A failing check (supply chain to quality tests, and the browser tests) marks its stage and the build failed
        // but does not stop the build: every later stage still runs, so one build shows every problem at once. Only
        // checkout, install, model assets and packaging stop it (nothing after them could run), and a release never
        // publishes from a failed build.
        stage('Supply chain') {
            // Known vulnerabilities at any severity in the npm lockfile (shipped and dev) fail the build, from OSV
            // (GitHub advisories, npm) and npm's own audit. The build-time Python requirements (fine-tuning; nothing
            // of it ships) are scanned too, but only reported. Plus the registry signature of every installed npm package. OSV-Scanner
            // is a pinned static binary, downloaded once and verified against its release checksums. Reports archived.
            environment {
                OSV_VERSION = '2.7.0'
                TOOLS = '/tmp/tablight-tools'
            }
            steps {
                catchError(buildResult: 'FAILURE', stageResult: 'FAILURE') {
                    sh '''
                        set -eu
                        bin="$TOOLS/osv-scanner-$OSV_VERSION"
                        if [ ! -x "$bin" ]; then
                            tmp="$(mktemp -d)"
                            base="https://github.com/google/osv-scanner/releases/download/v$OSV_VERSION"
                            curl -fsSL -o "$tmp/osv-scanner_linux_amd64" "$base/osv-scanner_linux_amd64"
                            curl -fsSL -o "$tmp/sums" "$base/osv-scanner_SHA256SUMS"
                            (cd "$tmp" && grep " osv-scanner_linux_amd64\\$" sums | sha256sum -c -)
                            mkdir -p "$TOOLS" && install -m 0755 "$tmp/osv-scanner_linux_amd64" "$bin"
                            rm -rf "$tmp"
                        fi
                        "$bin" --version
                        set +e
                        # Gate: the npm lockfile, which is what ships (and the dev tools that build it).
                        "$bin" scan source -L package-lock.json --format json --output reports/osv.json
                        "$bin" scan source -L package-lock.json
                        osv=$?
                        # Report only: the build-time Python requirements. They never ship, and some advisories on them
                        # have no fixed version yet, so they must not block every build. Read reports/osv-python.json.
                        "$bin" scan source -L scripts/finetune/requirements.txt --format json --output reports/osv-python.json
                        "$bin" scan source -L scripts/finetune/requirements.txt \
                            || echo "WARNING: known vulnerabilities in scripts/finetune/requirements.txt (build-time only, not a gate)"
                        npm audit --json > reports/npm-audit.json
                        npm audit --audit-level=low
                        audit=$?
                        npm audit signatures
                        sigs=$?
                        [ "$osv" -eq 0 ] && [ "$audit" -eq 0 ] && [ "$sigs" -eq 0 ]
                    '''
                }
            }
        }
        stage('Secret scan') {
            // gitleaks over every commit (so every tracked file, HEAD included; after git clean the rest is
            // node_modules and build output). The pinned release is downloaded once, verified against that release's
            // checksums file, and kept in /tmp. Findings are redacted in the report.
            environment {
                GITLEAKS_VERSION = '8.30.1'
                TOOLS = '/tmp/tablight-tools'
            }
            steps {
                catchError(buildResult: 'FAILURE', stageResult: 'FAILURE') {
                    sh '''
                        set -eu
                        bin="$TOOLS/gitleaks-$GITLEAKS_VERSION"
                        if [ ! -x "$bin" ]; then
                            tmp="$(mktemp -d)"
                            base="https://github.com/gitleaks/gitleaks/releases/download/v$GITLEAKS_VERSION"
                            tgz="gitleaks_${GITLEAKS_VERSION}_linux_x64.tar.gz"
                            curl -fsSL -o "$tmp/$tgz" "$base/$tgz"
                            curl -fsSL -o "$tmp/sums.txt" "$base/gitleaks_${GITLEAKS_VERSION}_checksums.txt"
                            (cd "$tmp" && grep " $tgz\\$" sums.txt | sha256sum -c -)
                            tar -xzf "$tmp/$tgz" -C "$tmp" gitleaks
                            mkdir -p "$TOOLS" && install -m 0755 "$tmp/gitleaks" "$bin"
                            rm -rf "$tmp"
                        fi
                        "$bin" version
                        "$bin" git --redact --no-banner --exit-code 1 --report-format json --report-path reports/gitleaks.json .
                    '''
                }
            }
        }
        // One after another, not side by side: the shared Jenkins host is small, and peak memory matters more than minutes.
        // Lint and type check re-check only what changed since the last build (results kept in /tmp, keyed by content).
        stage('Lint') {
            steps {
                catchError(buildResult: 'FAILURE', stageResult: 'FAILURE') {
                    sh 'npm run lint -- --cache --cache-strategy content --cache-location /tmp/tablight-eslint-cache/'
                }
            }
        }
        stage('Type check') {
            steps {
                catchError(buildResult: 'FAILURE', stageResult: 'FAILURE') {
                    sh 'npx --no-install tsc --noEmit --incremental --tsBuildInfoFile /tmp/tablight-tsc/tsbuildinfo'
                }
            }
        }
        stage('Unit tests') {
            steps {
                catchError(buildResult: 'FAILURE', stageResult: 'FAILURE') {
                    // --coverage: fails under the thresholds in vitest.config.ts; lcov/cobertura reports land in reports/coverage.
                    // --maxWorkers=1: one test file at a time. The shared 4 GB host has little free memory, and parallel
                    // workers made timing-sensitive tests fail at random (builds PR-6 #3/#5/#7, main #52). Slower, but
                    // a build here is not time critical; a red main is not acceptable.
                    sh 'npm test -- --coverage --maxWorkers=1 --reporter=default --reporter=junit --outputFile.junit=reports/unit.xml'
                }
            }
        }
        stage('Sonar') {
            // Self-hosted SonarQube Community (sonar-project.properties) with the unit coverage, on every build; the
            // build waits for the quality gate and fails with it. Community keeps one branch per project, so pull
            // requests go to their own project (tablight-pr) and never overwrite main's dashboard; main, tag and plain
            // job builds use tablight. Needs the Jenkins "Secret text" credential sonar-token (a missing one fails the
            // build). The scanner JVM is kept small (the host has 4 GB); sonar-project.properties caps its JS/TS analyzer too.
            environment {
                SONAR_SCANNER_JAVA_OPTS = '-Xmx512m'
                SONAR_PROJECT = "${env.CHANGE_ID ? '-Dsonar.projectKey=tablight-pr -Dsonar.projectName=Tablight-pull-requests' : ''}"
            }
            steps {
                catchError(buildResult: 'FAILURE', stageResult: 'FAILURE') {
                    withCredentials([string(credentialsId: 'sonar-token', variable: 'SONAR_TOKEN')]) {
                        sh 'npx --no-install sonar-scanner-npm -Dsonar.token="$SONAR_TOKEN" $SONAR_PROJECT'
                    }
                }
            }
        }
        stage('Prepare model assets') {
            steps {
                // model-cache.mjs removes any other model from public/models (only the bundled one may reach
                // dist). The bundled model (MODEL_REVISION `local-…`) is committed, so the cache is neither read
                // nor written for it: prepare:assets only verifies its SHA-256s. A downloaded model's pinned files
                // are kept in $MODEL_CACHE between builds and never copied over files the workspace has.
                sh 'node scripts/model-cache.mjs restore "$MODEL_CACHE"'
                sh 'npm run prepare:assets'
                sh 'node scripts/model-cache.mjs save "$MODEL_CACHE"'
            }
        }
        // Quality and browser tests run on every build (main, PRs, tags): nothing is skipped. Builds never run
        // side by side (disableConcurrentBuilds, one executor), so they have the host's memory to themselves.
        stage('Quality tests') {
            steps {
                catchError(buildResult: 'FAILURE', stageResult: 'FAILURE') {
                    sh 'npm run test:quality -- --reporter=junit --outputFile.junit=reports/quality.xml'
                }
            }
        }
        stage('Build and package') {
            steps {
                // package runs a fresh build plus the existing release gates, including ZIP size.
                sh 'npm run package'
                // CycloneDX SBOM of the production dependency tree, next to the ZIP.
                sh 'npm run sbom'
            }
        }
        stage('Browser tests') {
            environment {
                // Nightly asks for 200 tabs, other runs for PERF_TABS. The test opens only as many as the host's free
                // memory fits (tests/e2e/fixtures/perf-tabs.ts): the OOM killer took Chrome at 100 and 200 tabs here.
                PERF_TABS = "${isNightly() ? '200' : params.PERF_TABS}"
            }
            steps {
                sh 'npx --no-install playwright install chromium'
                // No root on this shared host: Chromium's system libraries go into a private folder.
                // catchError: a failure marks the build failed but the perf pass still runs.
                catchError(buildResult: 'FAILURE', stageResult: 'FAILURE') {
                    sh "scripts/ci/e2e-no-root.sh --reporter=list,junit --workers=${params.E2E_WORKERS} --grep-invert @perf"
                }
                // Hundreds of real tabs need the host's memory to themselves.
                catchError(buildResult: 'FAILURE', stageResult: 'FAILURE') {
                    withEnv(['PLAYWRIGHT_JUNIT_OUTPUT_FILE=reports/e2e-perf.xml']) {
                        sh 'scripts/ci/e2e-no-root.sh --reporter=list,junit --workers=1 --grep @perf'
                    }
                }
            }
        }
        stage('Archive release') {
            steps {
                archiveArtifacts artifacts: 'release/tablight-*.zip,release/tablight-*.sbom.cdx.json', fingerprint: true
            }
        }
        // The release stages run on every build. Only a release publishes (the RELEASE button on main, or a v1.2.3
        // tag); every other build runs them as a dry run: the next version, that the GitHub token can push, that the
        // tag and the release do not exist yet, the release notes and the checksums, and it logs what it would publish.
        stage('Bump version') {
            steps {
                script {
                    if (!isButtonRelease()) {
                        withCredentials([usernamePassword(credentialsId: 'dcc58858-b705-437a-adac-d64dd39c12a3',
                                usernameVariable: 'GH_USER', passwordVariable: 'GH_TOKEN')]) {
                            withEnv(["KIND=${(params.RELEASE ?: 'none') == 'none' ? 'patch' : params.RELEASE}"]) {
                                sh '''
                                    set -eu
                                    current=$(node -p "require('./package.json').version")
                                    next=$(node -e '
                                        const [ma, mi, pa] = process.argv[1].split(".").map(Number);
                                        const k = process.argv[2];
                                        console.log(k === "major" ? `${ma + 1}.0.0` : k === "minor" ? `${ma}.${mi + 1}.0` : `${ma}.${mi}.${pa + 1}`);
                                    ' "$current" "$KIND")
                                    api=https://api.github.com/repos/janithPriyankara/tablight
                                    push=$(curl -fsS -H "Authorization: Bearer $GH_TOKEN" "$api" | node -pe 'JSON.parse(require("fs").readFileSync(0)).permissions?.push === true')
                                    if [ "$push" != true ]; then echo "Dry run: the GitHub credential cannot push to the repository" >&2; exit 1; fi
                                    url="https://x-access-token:$GH_TOKEN@github.com/janithPriyankara/tablight.git"
                                    if [ -n "$(git ls-remote --tags "$url" "refs/tags/v$next")" ]; then
                                        echo "Dry run: tag v$next already exists on GitHub" >&2; exit 1
                                    fi
                                    echo "v$next" > release-tag-dry-run.txt
                                    echo "Dry run: a $KIND release would commit $current -> $next and push main with tag v$next (the token can push; the tag is free)."
                                '''
                            }
                        }
                    } else {
                        if (currentBuild.currentResult != 'SUCCESS') error('Not releasing: an earlier stage failed.')
                        withCredentials([usernamePassword(credentialsId: 'dcc58858-b705-437a-adac-d64dd39c12a3',
                                usernameVariable: 'GH_USER', passwordVariable: 'GH_TOKEN')]) {
                            sh '''
                                set -eu
                                git config user.name "Jenkins"
                                git config user.email "jenkins@users.noreply.github.com"
                                git checkout -B main
                                npm version "$RELEASE" -m "release %s"
                                # The ZIP was built before the bump; rebuild so its name and manifest carry the new version.
                                npm run package
                                npm run sbom
                                tag="v$(node -p "require('./package.json').version")"
                                url="https://x-access-token:$GH_TOKEN@github.com/janithPriyankara/tablight.git"
                                # Fails (and releases nothing) if main moved on GitHub while this build ran.
                                git push "$url" main "$tag"
                                echo "$tag" > release-tag.txt
                            '''
                        }
                        archiveArtifacts artifacts: 'release/tablight-*.zip,release/tablight-*.sbom.cdx.json', fingerprint: true
                    }
                }
            }
        }
        stage('GitHub release') {
            // Publishes for a v1.2.3 tag or the RELEASE button, only when every stage above passed; a dry run otherwise.
            steps {
                script {
                    if (!isRelease()) {
                        withCredentials([usernamePassword(credentialsId: 'dcc58858-b705-437a-adac-d64dd39c12a3',
                                usernameVariable: 'GH_USER', passwordVariable: 'GH_TOKEN')]) {
                            sh '''
                                set -eu
                                tag=$(cat release-tag-dry-run.txt)
                                version=$(node -p "require('./package.json').version")
                                api=https://api.github.com/repos/janithPriyankara/tablight
                                if [ "$(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $GH_TOKEN" "$api/releases/tags/$tag")" = 200 ]; then
                                    echo "Dry run: release $tag already exists on GitHub" >&2; exit 1
                                fi
                                if [ "$(git rev-parse --is-shallow-repository)" = true ]; then
                                    git fetch --quiet --unshallow https://github.com/janithPriyankara/tablight.git
                                fi
                                git fetch --quiet --tags --force https://github.com/janithPriyankara/tablight.git
                                node scripts/release-notes.mjs HEAD --tag "$tag" > release-notes.md
                                (cd release && sha256sum "tablight-$version.zip" "tablight-$version.sbom.cdx.json")
                                echo "Dry run: would publish GitHub release $tag with its ZIP, SBOM and SHA256SUMS. Notes:"
                                cat release-notes.md
                            '''
                        }
                    } else {
                        if (currentBuild.currentResult != 'SUCCESS') error('Not releasing: an earlier stage failed.')
                        withCredentials([usernamePassword(credentialsId: 'dcc58858-b705-437a-adac-d64dd39c12a3',
                                usernameVariable: 'GH_USER', passwordVariable: 'GH_TOKEN')]) {
                            sh '''
                                set -eu
                                TAG_NAME="${TAG_NAME:-$(cat release-tag.txt)}"
                                export TAG_NAME
                                version=$(node -p "require('./package.json').version")
                                if [ "v$version" != "$TAG_NAME" ]; then
                                    echo "Tag $TAG_NAME does not match package.json version $version; not releasing." >&2
                                    exit 1
                                fi
                                zip="release/tablight-$version.zip"
                                api=https://api.github.com/repos/janithPriyankara/tablight
                                auth="Authorization: Bearer $GH_TOKEN"
                                # A button release pushes its tag, which starts a tag build too: whichever comes second
                                # finds the release already there and stops here.
                                if [ "$(curl -s -o /dev/null -w '%{http_code}' -H "$auth" "$api/releases/tags/$TAG_NAME")" = 200 ]; then
                                    echo "Release $TAG_NAME already exists; nothing to do."
                                    exit 0
                                fi
                                # Notes: the feat/fix/perf commits since the previous version tag (scripts/release-notes.mjs).
                                if [ "$(git rev-parse --is-shallow-repository)" = true ]; then
                                    git fetch --quiet --unshallow https://github.com/janithPriyankara/tablight.git
                                fi
                                git fetch --quiet --tags --force https://github.com/janithPriyankara/tablight.git
                                node scripts/release-notes.mjs HEAD --tag "$TAG_NAME" > release-notes.md
                                echo "Release notes:" && cat release-notes.md
                                node -e 'const v = require("./package.json").version; process.stdout.write(JSON.stringify({
                                    tag_name: process.env.TAG_NAME, name: "Tablight " + v,
                                    body: require("fs").readFileSync("release-notes.md", "utf8") }))' > release-request.json
                                code=$(curl -s -o release.json -w '%{http_code}' -X POST -H "$auth" \\
                                    -H "Accept: application/vnd.github+json" "$api/releases" --data @release-request.json || echo curl-failed)
                                if [ "$code" != 201 ]; then
                                    echo "Creating the GitHub release failed: HTTP $code" >&2
                                    sed -n 1,20p release.json >&2
                                    exit 1
                                fi
                                id=$(node -p "require('./release.json').id")
                                page=$(node -p "require('./release.json').html_url")
                                # The ZIP, its CycloneDX SBOM, and SHA-256 sums of both (so a download can be checked).
                                sbom="release/tablight-$version.sbom.cdx.json"
                                (cd release && sha256sum "tablight-$version.zip" "tablight-$version.sbom.cdx.json" > SHA256SUMS)
                                for f in "$zip:application/zip" "$sbom:application/vnd.cyclonedx+json" "release/SHA256SUMS:text/plain"; do
                                    path="${f%%:*}"
                                    type="${f#*:}"
                                    name="$(basename "$path")"
                                    code=$(curl -s -o asset.json -w '%{http_code}' -X POST -H "$auth" \\
                                        -H "Content-Type: $type" --data-binary "@$path" \\
                                        "https://uploads.github.com/repos/janithPriyankara/tablight/releases/$id/assets?name=$name" \\
                                        || echo curl-failed)
                                    if [ "$code" != 201 ]; then
                                        echo "Uploading $path failed: HTTP $code" >&2
                                        sed -n 1,20p asset.json >&2
                                        exit 1
                                    fi
                                done
                                echo "Released: $page"
                            '''
                        }
                    }
                }
            }
        }
    }
    post {
        always {
            script {
                if (workspaceStarted) {
                    junit testResults: 'reports/*.xml', allowEmptyResults: true
                    archiveArtifacts artifacts: 'reports/**,test-results/**', allowEmptyArchive: true
                } else {
                    echo 'No workspace was started; skipping reports.'
                }
            }
        }
        success { script { githubStatus('success', "Build #${env.BUILD_NUMBER} passed") } }
        unstable { script { githubStatus('failure', "Build #${env.BUILD_NUMBER} has failing tests") } }
        failure { script { githubStatus('failure', "Build #${env.BUILD_NUMBER} failed") } }
        aborted { script { githubStatus('error', "Build #${env.BUILD_NUMBER} was stopped") } }
        cleanup {
            script {
                if (!keepsWorkspace()) {
                    // A pull request or tag build: its reports and release files are archived by now (post always and
                    // the archive stages run first), so the whole throwaway workspace goes, passed or failed.
                    deleteDir()
                } else if (workspaceStarted) {
                    // Keep node_modules for the next build; everything else git does not track goes.
                    sh 'git clean -ffdx -e node_modules'
                } else {
                    echo 'No workspace was started; skipping cleanup.'
                }
            }
        }
    }
}
