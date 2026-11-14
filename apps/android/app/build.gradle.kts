plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.serialization)
    alias(libs.plugins.kotlin.compose)
}

// The website this app belongs to: the App Link host (manifest) and the built-in trusted pairing origin (BuildConfig).
// Change it here only.
val websiteHost = "esp-auto.mathew.workers.dev"

android {
    namespace = "pb.app"
    compileSdk = 36
    compileSdkMinor = 1

    defaultConfig {
        applicationId = "com.scalexy.espauto.phonebridge"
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
    implementation(libs.androidx.core)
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
    implementation(libs.compose.tooling.preview)
    implementation(libs.activity.compose)
    implementation(libs.serialization.json)
    debugImplementation(libs.compose.tooling)
}
