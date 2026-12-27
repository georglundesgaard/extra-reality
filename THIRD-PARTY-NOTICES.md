# Third-party notices

The [MIT License](LICENSE) covers this project's own code and documents.
The files below come from other people and keep their own licenses; MIT
does not relicense them.

## Icons — CC BY 3.0

The twelve SVG icons in `client/src/assets/` are by Lorc and Delapouite,
from [game-icons.net](https://game-icons.net), used under
[CC BY 3.0](https://creativecommons.org/licenses/by/3.0/). Each was
normalized for this project (background layer removed,
`fill="currentColor"`); the artwork is otherwise unchanged.

[`client/CREDITS.md`](client/CREDITS.md) lists every file with its icon
name, author and source. The web client serves the same list at
`/CREDITS.md` and links to it from the login screen.

## Gradle Wrapper — Apache License 2.0

`gradlew`, `gradlew.bat` and `gradle/wrapper/gradle-wrapper.jar` are the
[Gradle](https://gradle.org) Wrapper, under the
[Apache License 2.0](https://www.apache.org/licenses/LICENSE-2.0).

## Libraries

No library is copied into this repository. Gradle and npm fetch them at
build time, each under its own license; the build files and lock files
name them. This file does not list them, and nothing yet collects their
notices for a build that ships them bundled.

## Adding an asset

Art that is not made for this project must be CC0, or CC BY with
attribution per file. Nothing under a non-commercial (NC) or
no-derivatives (ND) license is accepted. Add the file's row to the
credits list next to it, and its source to this file, before it is used
anywhere.
