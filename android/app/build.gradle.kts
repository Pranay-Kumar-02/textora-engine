plugins {
    id("com.android.application")
}

// The app has the version of Textora itself
val textoraVersion = Regex("__version__ = \"(\\d+)\\.(\\d+)\\.(\\d+)\"")
    .find(rootDir.resolve("../src/textora_engine/__init__.py").readText())!!.groupValues.drop(1).map(String::toInt)

// The key that signs a release is only in the environment, never in the repository
val signingKey: String? = System.getenv("ANDROID_KEYSTORE")

android {
    namespace = "app.textora"
    compileSdk = 36

    defaultConfig {
        applicationId = "io.github.pranaykumar02.textora"
        minSdk = 26
        targetSdk = 36
        versionName = textoraVersion.joinToString(".")
        versionCode = textoraVersion.let { (major, minor, patch) -> major * 10_000 + minor * 100 + patch }
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }
    signingConfigs {
        if (signingKey != null) create("release") {
            storeFile = file(signingKey)
            storePassword = System.getenv("ANDROID_KEYSTORE_PASSWORD")
            keyAlias = "textora"
            keyPassword = System.getenv("ANDROID_KEYSTORE_PASSWORD")
        }
    }
    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.findByName("release")
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    lint {
        warningsAsErrors = false
        abortOnError = true
    }
}

dependencies {
    implementation("androidx.activity:activity:1.13.1")
    implementation("com.journeyapps:zxing-android-embedded:4.3.0")
    testImplementation("junit:junit:4.13.2")
    androidTestImplementation("androidx.test:core:1.7.0")
    androidTestImplementation("androidx.test:runner:1.7.0")
    androidTestImplementation("androidx.test.ext:junit:1.3.0")
    androidTestImplementation("androidx.test.uiautomator:uiautomator:2.3.0")
}
