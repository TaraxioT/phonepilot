import java.util.Properties

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.compose)
}

// Deployment-specific values: a Gradle property (-Pphonepilot.applicationId=… or gradle.properties), else the same key in
// the git-ignored local.properties (written by `npx phonepilot`), else the example default.
val localProperties = Properties().apply {
    val file = rootProject.file("local.properties")
    if (file.isFile) file.inputStream().use { load(it) }
}
fun phonepilotSetting(key: String, default: String): String =
    (findProperty(key) as String?)?.trim()?.takeIf { it.isNotEmpty() }
        ?: localProperties.getProperty(key)?.trim()?.takeIf { it.isNotEmpty() }
        ?: default

// The Android application id (your own, so your signing key and assetlinks.json match it).
val phonepilotApplicationId = phonepilotSetting("phonepilot.applicationId", "dev.phonepilot.app")
// The hub this app belongs to: the App Link host (manifest) and the built-in trusted pairing origin (BuildConfig).
val websiteHost = phonepilotSetting("phonepilot.hubHost", "phonepilot.example.com")

android {
    namespace = "pb.app"
    compileSdk = 36
    compileSdkMinor = 1

    defaultConfig {
        applicationId = phonepilotApplicationId
        minSdk = 29
        targetSdk = 35
        versionCode = 2
        versionName = "0.3.0"
        buildConfigField("String", "WEBSITE_HOST", "\"$websiteHost\"")
        manifestPlaceholders["websiteHost"] = websiteHost
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            // Sideloaded personal build: sign release with the debug key until a real key exists.
            signingConfig = signingConfigs.getByName("debug")
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_21
        targetCompatibility = JavaVersion.VERSION_21
    }
    buildFeatures { buildConfig = true; compose = true }
}

kotlin { jvmToolchain(21) }

dependencies {
    implementation(project(":core"))
    implementation(libs.coroutines.android)
    implementation(libs.okhttp)
    implementation(libs.gms.code.scanner)
    implementation(libs.mlkit.text)
    implementation(platform(libs.compose.bom))
    implementation(libs.compose.ui)
    implementation(libs.compose.google.fonts)
    implementation(libs.compose.foundation)
    implementation(libs.compose.material3)
    implementation(libs.compose.icons)
    implementation(libs.activity.compose)
}
