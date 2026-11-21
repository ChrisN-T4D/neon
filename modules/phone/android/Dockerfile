FROM eclipse-temurin:17-jdk
ENV ANDROID_HOME=/opt/android
ENV ANDROID_SDK_ROOT=/opt/android
ENV PATH=$PATH:/opt/android/cmdline-tools/latest/bin:/opt/android/platform-tools
RUN apt-get update && apt-get install -y --no-install-recommends unzip curl git && rm -rf /var/lib/apt/lists/*
RUN mkdir -p /opt/android/cmdline-tools && cd /tmp \
 && curl -fsSLo t.zip https://dl.google.com/android/repository/commandlinetools-linux-11076708_latest.zip \
 && unzip -q t.zip && mv cmdline-tools /opt/android/cmdline-tools/latest && rm t.zip
RUN yes | sdkmanager --licenses >/dev/null 2>&1; \
    sdkmanager "platform-tools" "platforms;android-35" "build-tools;35.0.0" >/dev/null
WORKDIR /work
