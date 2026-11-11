plugins {
    alias(libs.plugins.kotlin.jvm)
    alias(libs.plugins.kotlin.serialization)
}

kotlin { jvmToolchain(21) }
java { toolchain { languageVersion.set(JavaLanguageVersion.of(21)) } }

dependencies {
    api(libs.serialization.json)
    api(libs.coroutines.core)
    testImplementation(libs.junit)
    testImplementation(libs.coroutines.test)
}

// Golden vectors: contracts/fixtures is the single source of truth, copied into the test classpath.
val copyFixtures by tasks.registering(Sync::class) {
    from(rootDir.resolve("../../contracts/fixtures"))
    into(layout.buildDirectory.dir("fixtures/fixtures"))
}
sourceSets["test"].resources.srcDir(copyFixtures.map { layout.buildDirectory.dir("fixtures").get() })
