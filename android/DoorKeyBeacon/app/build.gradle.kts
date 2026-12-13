plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "net.pyeong.doorkeybeacon"
    compileSdk = 35

    defaultConfig {
        applicationId = "net.pyeong.doorkeybeacon"
        minSdk = 29
        targetSdk = 35
        versionCode = 3
        versionName = "1.2"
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
}

// 외부 라이브러리 없음 (플랫폼 API만 사용)
dependencies {
}
