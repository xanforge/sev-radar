plugins { id("com.android.application") }
android {
    namespace = "com.xanforge.sevradar"
    compileSdk = 34
    defaultConfig {
        applicationId = "com.xanforge.sevradar"
        minSdk = 26
        targetSdk = 34
        versionCode = 2
        versionName = "1.1.0"
    }
    buildTypes {
        release { isMinifyEnabled = false }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}
