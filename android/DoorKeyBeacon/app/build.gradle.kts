plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}

android {
    namespace = "net.pyeong.doorkeybeacon"
    compileSdk = 35

    defaultConfig {
        applicationId = "net.pyeong.doorkeybeacon"
        minSdk = 29
        targetSdk = 35
        versionCode = 5
        versionName = "1.3.1"
    }

    // CI(GitHub Actions): 레포 secret의 키스토어로 서명. 로컬(Android Studio): 디버그 키.
    // 앱 업데이트는 서명이 같아야 설치되므로, secret에는 지금 폰에 깔린 앱을 서명한 키스토어
    // (Android Studio 디버그 키 ~/.android/debug.keystore)를 넣는다.
    val ciKeystore = System.getenv("ANDROID_KEYSTORE_FILE")?.takeIf { it.isNotBlank() }
    signingConfigs {
        if (ciKeystore != null) {
            create("ci") {
                storeFile = file(ciKeystore)
                storePassword = System.getenv("ANDROID_KEYSTORE_PASSWORD")?.takeIf { it.isNotEmpty() } ?: "android"
                keyAlias = System.getenv("ANDROID_KEY_ALIAS")?.takeIf { it.isNotEmpty() } ?: "androiddebugkey"
                keyPassword = System.getenv("ANDROID_KEY_PASSWORD")?.takeIf { it.isNotEmpty() } ?: "android"
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.getByName(if (ciKeystore != null) "ci" else "debug")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    buildFeatures {
        compose = true
    }
}

// 화면: Jetpack Compose + Material 3 (stable). CI(GitHub Actions)가 의존성을 받아 빌드한다
dependencies {
    val composeBom = platform("androidx.compose:compose-bom:2024.12.01")  // Compose 1.7.6, Material3 1.3.1
    implementation(composeBom)
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.foundation:foundation")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.material:material-icons-core")
    implementation("androidx.activity:activity-compose:1.9.3")
}
