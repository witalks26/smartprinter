import org.jetbrains.kotlin.gradle.dsl.JvmTarget
import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

val server = (property("signageServer") as String).trimEnd('/')
val allowHttp = (findProperty("signageAllowHttp") as String?) == "true"
require(Regex("https?://[A-Za-z0-9.-]+(:\\d+)?").matches(server)) { "signageServer must look like https://signage.example.com" }
require(server.startsWith("https://") || allowHttp) { "signageServer must start with https:// (for a test on your own computer, add -PsignageAllowHttp=true)" }

// The signing key lives outside the repository; build-apk.sh makes it and passes this file.
val signing = (findProperty("signageSigning") as String?)?.let { path -> Properties().apply { file(path).inputStream().use(::load) } }

android {
    namespace = "com.rokosolutions.signage"
    compileSdk = 36
    defaultConfig {
        applicationId = "com.rokosolutions.signage"
        minSdk = 24 // Android 7
        targetSdk = 35
        versionCode = 1 // raise both for every APK you send out
        versionName = "1.0.0"
        buildConfigField("String", "SERVER", "\"$server\"")
        buildConfigField("boolean", "TEST", "$allowHttp") // lets e2e/player.mjs crash the app; never true for a real panel
        manifestPlaceholders["network"] = if (allowHttp) "@xml/network_local" else "@xml/network"
    }
    signingConfigs {
        if (signing != null) create("release") {
            storeFile = file(signing.getProperty("storeFile"))
            storePassword = signing.getProperty("storePassword")
            keyAlias = signing.getProperty("keyAlias")
            keyPassword = signing.getProperty("storePassword")
        }
    }
    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"))
            signingConfig = signingConfigs.findByName("release")
        }
    }
    buildFeatures { buildConfig = true }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    lint { checkReleaseBuilds = false }
}

kotlin { compilerOptions { jvmTarget.set(JvmTarget.JVM_17) } }

dependencies {
    implementation("androidx.core:core-ktx:1.17.0")
    implementation("androidx.media3:media3-exoplayer:1.9.5")
    implementation("androidx.work:work-runtime:2.11.2")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.10.2")
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20250517")
    testImplementation("com.squareup.okhttp3:mockwebserver:4.12.0")
}
