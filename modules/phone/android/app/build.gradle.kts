import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}
android {
    namespace = "app.neon.phone"
    compileSdk = 35
    buildToolsVersion = "35.0.0"
    defaultConfig {
        applicationId = "app.neon.phone"
        minSdk = 29
        targetSdk = 35
        // Neon's one shared version (VERSION at the repo root), written here by tools/version.mjs: never set it by hand or per build.
        val v = Properties().also { p -> rootProject.file("version.properties").inputStream().use { p.load(it) } }
        versionCode = v.getProperty("versionCode").trim().toInt()
        versionName = v.getProperty("versionName").trim()
        // Install-specific addresses are NOT built in: the app learns Neon's address and the backup routes when it pairs.
        // A build can still carry defaults for phones paired before that (your own build env file sets these):
        //   NEON_DEFAULT_URL      Neon's web address           NEON_GATEWAY_FALLBACKS  backup gateway routes, comma separated
        //   NEON_DEFAULT_GATEWAY  the pairing screen's default  NEON_TRUSTED_SUFFIX     extra trusted host suffix, like .lab.example.com
        buildConfigField("String", "DEFAULT_NEON_URL", "\"" + (System.getenv("NEON_DEFAULT_URL") ?: "") + "\"")
        buildConfigField("String", "DEFAULT_GATEWAY", "\"" + (System.getenv("NEON_DEFAULT_GATEWAY") ?: "") + "\"")
        buildConfigField("String", "GATEWAY_FALLBACKS", "\"" + (System.getenv("NEON_GATEWAY_FALLBACKS") ?: "") + "\"")
        buildConfigField("String", "TRUSTED_SUFFIX", "\"" + (System.getenv("NEON_TRUSTED_SUFFIX") ?: "") + "\"")
    }
    signingConfigs {
        val ks = System.getenv("SIGNING_KEYSTORE_PATH")
        if (ks != null) create("release") {
            storeFile = file(ks)
            storePassword = System.getenv("SIGNING_STORE_PASSWORD")
            keyAlias = System.getenv("SIGNING_KEY_ALIAS")
            keyPassword = System.getenv("SIGNING_KEY_PASSWORD")
        }
    }
    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfigs.findByName("release")?.let { signingConfig = it }
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
    buildFeatures { compose = true; buildConfig = true }
}
dependencies {
    implementation(platform("androidx.compose:compose-bom:2024.10.01"))
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.ui:ui")
    implementation("androidx.activity:activity-compose:1.9.3")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.8.7")
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20240303")
}
