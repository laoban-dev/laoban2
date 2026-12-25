/**
 * Unmodified UTF-8 resource snapshot from the supplied Laoban 1 source archive.
 * Source: review-laoban-2026-12-25-001(1).zip SHA-256 c2756fc39b6542e4ad5240cd37f3dba7a042d21b47370a3c188e333634227c79
 * Templates are from common/templates.zip (includes the original .npmrc placeholder).
 * LICENSE.md is the original MIT licence. Do not evaluate scripts in this resource map.
 * Embedded as TypeScript so both source and compiled/published CLI use identical bytes.
 */
export const bundledLegacyResources:ReadonlyMap<string,string>=new Map([
    ["LICENSE.md",
        "Copyright (c)2020-2023 Philip Rice\r\n"+
        "\r\n"+
        "\r\n"+
        "Permission is hereby granted, free of charge, to any person obtaining a copy\r\n"+
        "of this software and associated documentation files (the \"Software\"), to deal\r\n"+
        "in the Software without restriction, including without limitation the rights\r\n"+
        "to use, copy, modify, merge, publish, distribute, sublicense, and/or sell\r\n"+
        "copies of the Software, and to permit persons to whom the Software is\r\n"+
        "furnished to do so, subject to the following conditions:\r\n"+
        "\r\n"+
        "The above copyright notice and this permission notice shall be included in all\r\n"+
        "copies or substantial portions of the Software.\r\n"+
        "\r\n"+
        "THE SOFTWARE IS PROVIDED \"AS IS\", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR\r\n"+
        "IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,\r\n"+
        "FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE\r\n"+
        "AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER\r\n"+
        "LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,\r\n"+
        "OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE\r\n"+
        "SOFTWARE."],
    ["init/README.md",
        "These are currently 'aspirational files'. i.e. I am thinking about to make it easy for\r\n"+
        "the first five minutes with `laoban`\r\n"+
        "\r\n"+
        "The intention is that installing and getting going with a project is\r\n"+
        "\r\n"+
        "```shell\r\n"+
        "laoban init typescript   # Note that 'typescript will point to the init subdirectory 'typescript' which points to the latest version of typescript\r\n"+
        "\r\n"+
        "laoban init typescript java # Here we are more ambitious.\r\n"+
        "``` \r\n"+
        "This should create a suitable `laoban.json` and in every child directory that has a `package.json` it will\r\n"+
        "add a `package.details.json` extracting the name and description from the existing `package.json`.\r\n"+
        "\r\n"+
        "In the second example it's more complex. We need to merge things so that we can create the write parents in the\r\n"+
        "`laoban.json` and different `package.details.json`\r\n"+
        "\r\n"+
        "It _should_ also populate the `dependencies` and `devDependencies` and some other things... \r\n"+
        "But really this should be done in a template. Still it gets going quickly.\r\n"+
        "\r\n"+
        "We obviously need a `--preview` which instead of creating the files just dumps them to the output... \r\n"+
        "\r\n"+
        "# Implementation\r\n"+
        "\r\n"+
        "Probably start with the 'notemplate' so that we can just 'get running'. That's actually pretty cool... lets templates \r\n"+
        "be added later. That would mean that we don't do anything with package.json... \r\n"+
        "and means that updating version numbers is thus a pain.\r\n"+
        "\r\n"+
        "\r\n"+
        "\r\n"+
        "\r\n"+
        "\r\n"+
        "\r\n"],
    ["init/allInits.json",
        "{\r\n"+
        "  \"typescript_react\": \"@laoban@/init/typescript_react\",\r\n"+
        "  \"typescript\":       \"@laoban@/init/typescript\",\r\n"+
        "  \"typescript_405\":   \"@laoban@/init/typescript_405\",\r\n"+
        "  \"javascript\":       \"@laoban@/init/javascript_core\"\r\n"+
        "}"],
    ["init/javascript_core/.init.json",
        "{\r\n"+
        "  \"laoban.json\":          {\r\n"+
        "    \"packageManager\": \"yarn\",\r\n"+
        "    \"parents\":        [\r\n"+
        "      \"@laoban@/laoban.json/core.laoban.json\",\r\n"+
        "      \"@laoban@/laoban.json/javascript.laoban.json\"\r\n"+
        "    ],\r\n"+
        "    \"properties\":     {\r\n"+
        "      \"license\":    \"${packageJson.license}\",\r\n"+
        "      \"repository\": \"${packageJson.repository}\"\r\n"+
        "    },\r\n"+
        "    \"templates\":      {\r\n"+
        "      \"javascript\": \"@laoban@/templates/javascript\"\r\n"+
        "    }\r\n"+
        "  },\r\n"+
        "  \"package.details.json\": {\r\n"+
        "    \"variableFiles\": {\"packageJson\": \"project.json\"},\r\n"+
        "    \"contents\":      {\r\n"+
        "      \"template\":    \"javascript\",\r\n"+
        "      \"name\":        \"${packageJson.name}\",\r\n"+
        "      \"description\": \"${packageJson.description}\",\r\n"+
        "      \"packageJson\": {\r\n"+
        "        \"dependencies\":    {},\r\n"+
        "        \"devDependencies\": {}\r\n"+
        "      },\r\n"+
        "      \"links\":       [],\r\n"+
        "      \"guards\":      {\r\n"+
        "        \"compile\": false,\r\n"+
        "        \"publish\": false,\r\n"+
        "        \"test\":    true\r\n"+
        "      }\r\n"+
        "    }\r\n"+
        "  }\r\n"+
        "}\r\n"],
    ["init/typescript/.init.json",
        "{\r\n"+
        "  \"parents\": [\r\n"+
        "    \"@laoban@/init/typescript_405\"\r\n"+
        "  ]\r\n"+
        "}\r\n"],
    ["init/typescript_405/.init.json",
        "{\r\n"+
        "  \"parents\":     [\r\n"+
        "    \"@laoban@/init/typescript_core\"\r\n"+
        "  ],\r\n"+
        "  \"laoban.json\": {\r\n"+
        "    \"templates\": {\r\n"+
        "      \"typescript\": \"@laoban@/templates/typescript_405\"\r\n"+
        "    }\r\n"+
        "  }\r\n"+
        "}\r\n"],
    ["init/typescript_core/.init.json",
        "{\r\n"+
        "  \"markers\":              [\"json:packageJson.devDependencies.typescript\"],\r\n"+
        "  \"parents\":              [\r\n"+
        "    \"@laoban@/init/javascript_core\"\r\n"+
        "  ],\r\n"+
        "  \"laoban.json\":          {\r\n"+
        "    \"packageManager\": \"yarn\",\r\n"+
        "    \"parents\":        [\r\n"+
        "      \"@laoban@/laoban.json/typescript.laoban.json\",\r\n"+
        "      \"@laoban@/laoban.json/typescript.publish.laoban.json\"\r\n"+
        "    ],\r\n"+
        "    \"defaultEnv\":     {\r\n"+
        "      \"NPM_TOKEN\": \"\"\r\n"+
        "    }\r\n"+
        "  },\r\n"+
        "  \"package.details.json\": {\r\n"+
        "    \"guardfile\":     \"project.json\",\r\n"+
        "    \"variableFiles\": {\"packageJson\": \"project.json\"},\r\n"+
        "    \"contents\":      {\r\n"+
        "      \"template\": \"typescript\",\r\n"+
        "      \"guards\":   {\r\n"+
        "        \"compile\": true\r\n"+
        "      }\r\n"+
        "    }\r\n"+
        "  }\r\n"+
        "}\r\n"],
    ["init/typescript_react/.init.json",
        "{\r\n"+
        "  \"markers\":              [\"json:packageJson.dependencies.react\"],\r\n"+
        "  \"parents\":              [\r\n"+
        "    \"@laoban@/init/typescript\"\r\n"+
        "  ],\r\n"+
        "  \"laoban.json\":          {\r\n"+
        "    \"packageManager\": \"yarn\",\r\n"+
        "    \"parents\":        [\r\n"+
        "      \"@laoban@/laoban.json/react.laoban.json\"\r\n"+
        "    ],\r\n"+
        "    \"templates\":   {\r\n"+
        "      \"typescript_react\": \"@laoban@/templates/typescript_react\"\r\n"+
        "    }\r\n"+
        "  },\r\n"+
        "  \"package.details.json\": {\r\n"+
        "    \"contents\": {\r\n"+
        "      \"template\": \"typescript_react\"\r\n"+
        "    }\r\n"+
        "  }\r\n"+
        "}"],
    ["laoban.json/core.laoban.json",
        "{\r\n"+
        "  \"packageManager\": \"yarn\",\r\n"+
        "  \"templateDir\":    \"${laobanDirectory}/templates\",\r\n"+
        "  \"templates\":      {\r\n"+
        "    \"javascript\": \"@laoban@/templates/javascript\"\r\n"+
        "  },\r\n"+
        "  \"versionFile\":    \"${laobanDirectory}/version.txt\",\r\n"+
        "  \"log\":            \".log\",\r\n"+
        "  \"status\":         \".status\",\r\n"+
        "  \"profile\":        \".profile\",\r\n"+
        "  \"scripts\":        {\r\n"+
        "    \"clean\": {\r\n"+
        "      \"description\": \"Cleans up laoban (removing cache/status/profile/logs...\", \"commands\": [\r\n"+
        "        {\"command\": \"file:rm(${status})\"},\r\n"+
        "        {\"command\": \"file:rm(${profile})\"},\r\n"+
        "        {\"command\": \"file:rmDir(${laobanDirectory}/.session)\"},\r\n"+
        "        {\"command\": \"file:rmDir(${cacheDir})\"},\r\n"+
        "        {\"command\": \"file:rm(.package.details.test.json)\"},\r\n"+
        "        {\"command\": \"file:rm(${laobanDirectory}/.version.test.txt)\"},\r\n"+
        "        {\"command\": \"file:rm(${laobanDirectory}/.laoban.test.json)\"},\r\n"+
        "        {\"command\": \"file:rmLog()\"}\r\n"+
        "      ]\r\n"+
        "    },\r\n"+
        "    \"log\":   {\r\n"+
        "      \"description\": \"Shows the last log from the last command\",\r\n"+
        "      \"commands\":    [\"file:tail(${log})\"],\r\n"+
        "\r\n"+
        "      \"noLogOverwrite\": true\r\n"+
        "    },\r\n"+
        "    \"logtail\":   {\r\n"+
        "      \"description\": \"Shows the last file lines of the log from the last command\",\r\n"+
        "      \"commands\":    [\"file:tail(${log})\"],\r\n"+
        "\r\n"+
        "      \"noLogOverwrite\": true\r\n"+
        "    }\r\n"+
        "  },\r\n"+
        "  \"properties\":     {\r\n"+
        "    \"license\": \"MIT\"\r\n"+
        "  }\r\n"+
        "}"],
    ["laoban.json/focuson.laoban.json",
        "{\r\n"+
        "  \"scripts\": {\r\n"+
        "    \"ls-generated\":       {\r\n"+
        "      \"description\": \"lists all the projects that were generated\",\r\n"+
        "      \"commands\":    [\r\n"+
        "        \"js:process.cwd()\"\r\n"+
        "      ],\r\n"+
        "      \"guard\":       \"${packageDetails.guards.generated}\"\r\n"+
        "    },\r\n"+
        "    \"kill-generated-src\": {\r\n"+
        "      \"description\": \"removes the src folders \",\r\n"+
        "      \"guard\":       \"${packageDetails.guards.generated}\",\r\n"+
        "      \"osGuard\":     \"Windows\",\r\n"+
        "      \"commands\":    [\r\n"+
        "        \"rmdir /Q /S src \"\r\n"+
        "      ]\r\n"+
        "    },\r\n"+
        "    \"ls-generate\":        {\r\n"+
        "      \"description\": \"lists the projects that will respond to the generate command\",\r\n"+
        "      \"guard\":       \"${packageDetails.guards.generator}\",\r\n"+
        "      \"commands\":    [\r\n"+
        "        {\r\n"+
        "          \"name\":    \"generate\",\r\n"+
        "          \"command\": \"js:`${process.cwd()} ${packageDetails.name}`\"\r\n"+
        "        }\r\n"+
        "      ]\r\n"+
        "    },\r\n"+
        "    \"generate\":           {\r\n"+
        "      \"description\": \"generates the type script and java projects\",\r\n"+
        "      \"guard\":       \"${packageDetails.guards.generator}\",\r\n"+
        "      \"commands\":    [\r\n"+
        "        {\r\n"+
        "          \"name\":    \"generate\",\r\n"+
        "          \"command\": \" npx ts-node src/focuson.generate.ts\",\r\n"+
        "          \"status\":  true\r\n"+
        "        }\r\n"+
        "      ]\r\n"+
        "    }\r\n"+
        "  }\r\n"+
        "}"],
    ["laoban.json/javascript.laoban.json",
        "{\r\n"+
        "  \"scripts\": {\r\n"+
        "    \"test\":         {\r\n"+
        "      \"description\": \"runs ${packageManager} test\",\r\n"+
        "      \"inLinksOrder\": true, \"showShell\": true,\r\n"+
        "      \"guard\":       {\"value\": \"${packageDetails.guards.test}\", \"default\": true},\r\n"+
        "      \"commands\":    [{\"name\": \"test\", \"command\": \"${packageManager} test\", \"status\": true}]\r\n"+
        "    },\r\n"+
        "    \"ls-tests\":     {\r\n"+
        "      \"description\": \"lists the projects with tests in them\",\r\n"+
        "      \"guard\":       \"${packageDetails.guards.test}\",\r\n"+
        "      \"commands\":    [\"js:process.cwd()\"]\r\n"+
        "    }\r\n"+
        "  }\r\n"+
        "}"],
    ["laoban.json/ls.laoban.json",
        "{\r\n"+
        "  \"scripts\": {\r\n"+
        "    \"ls\":        {\r\n"+
        "      \"description\": \"lists all the projects\",\r\n"+
        "      \"commands\":    [\r\n"+
        "        \"js:process.cwd()\"\r\n"+
        "      ]\r\n"+
        "    },\r\n"+
        "    \"ls-deps\":   {\r\n"+
        "      \"description\": \"lists all the projects, and which other projects they depend on\",\r\n"+
        "      \"commands\":    [\r\n"+
        "        \"js:'${packageDetails.name}  => '.padEnd(30,' ') + '${packageDetails.guards.links}'\"\r\n"+
        "      ]\r\n"+
        "    },\r\n"+
        "    \"ls-names\":  {\r\n"+
        "      \"description\": \"lists all the projects and their nams \",\r\n"+
        "      \"commands\":    [\r\n"+
        "        \"js:`${process.cwd().padEnd(50)} ${packageDetails.name}`\"\r\n"+
        "      ]\r\n"+
        "    }, \"lsDist\": {\r\n"+
        "      \"description\": \"check that the directory option works\",\r\n"+
        "      \"commands\":    [\r\n"+
        "        {\r\n"+
        "          \"command\":   \"js:process.cwd()\",\r\n"+
        "          \"directory\": \"dist\"\r\n"+
        "        }\r\n"+
        "      ]\r\n"+
        "    }\r\n"+
        "  }\r\n"+
        "}"],
    ["laoban.json/mvn.laoban.json",
        "{\r\n"+
        "  \"scripts\": {\r\n"+
        "    \"ls-mvn\":            {\r\n"+
        "      \"description\": \"Lists all the maven projects\",\r\n"+
        "      \"commands\":    [\r\n"+
        "        {\r\n"+
        "          \"guard\":   \"${packageDetails.guards.mvn}\",\r\n"+
        "          \"command\": \"js:process.cwd()\"\r\n"+
        "        }\r\n"+
        "      ]\r\n"+
        "    },\r\n"+
        "    \"mvn\":               {\r\n"+
        "      \"description\":  \"Calls mvn with the arguments. So for example 'laoban mvn clean install'\",\r\n"+
        "      \"inLinksOrder\": true,\r\n"+
        "      \"passThruArgs\": \"the arguments that are passed through to maven\",\r\n"+
        "      \"commands\": [    {\r\n"+
        "        \"guard\":   \"${packageDetails.guards.mvn}\",\r\n"+
        "        \"command\": \"mvn ${passThruArgs}\"\r\n"+
        "      }]\r\n"+
        "    },\r\n"+
        "    \"mvn-clean-install\": {\r\n"+
        "      \"description\":  \"mvn clean install\",\r\n"+
        "      \"inLinksOrder\": true,\r\n"+
        "      \"commands\":     [\r\n"+
        "        {\r\n"+
        "          \"guard\":   \"${packageDetails.guards.mvn}\",\r\n"+
        "          \"name\":    \"mvn-clean-install\",\r\n"+
        "          \"command\": \"mvn clean install\",\r\n"+
        "          \"status\":  true\r\n"+
        "        }\r\n"+
        "      ]\r\n"+
        "    },\r\n"+
        "    \"mvn-clean\":         {\r\n"+
        "      \"description\": \"mvn clean\",\r\n"+
        "      \"commands\":    [\r\n"+
        "        {\r\n"+
        "          \"guard\":   \"${packageDetails.guards.mvn}\",\r\n"+
        "          \"command\": \"mvn clean\"\r\n"+
        "        }\r\n"+
        "      ]\r\n"+
        "    },\r\n"+
        "    \"mvn-compile\":       {\r\n"+
        "      \"description\":  \"mvn compile\",\r\n"+
        "      \"inLinksOrder\": true,\r\n"+
        "      \"commands\":     [\r\n"+
        "        {\r\n"+
        "          \"guard\":   \"${packageDetails.guards.mvn}\",\r\n"+
        "          \"name\":    \"mvn-compile\",\r\n"+
        "          \"command\": \"mvn compile\",\r\n"+
        "          \"status\":  true\r\n"+
        "        }\r\n"+
        "      ]\r\n"+
        "    }\r\n"+
        "  }\r\n"+
        "}"],
    ["laoban.json/npm.laoban.json",
        "{\r\n"+
        "  \"packageManager\": \"npm\",\r\n"+
        "  \"scripts\":        {\r\n"+
        "    \"npm_install\": {\r\n"+
        "      \"description\": \"Executes npm install in each project\", \"commands\": [\"npm install\"]\r\n"+
        "    }\r\n"+
        "  }\r\n"+
        "}"],
    ["laoban.json/pact.laoban.json",
        "{\r\n"+
        "  \"scripts\": {\r\n"+
        "    \"runPact\":                {\r\n"+
        "      \"osGuard\":     \"Windows_NT\",\r\n"+
        "      \"description\": \"runs the pactserver as a stub\",\r\n"+
        "      \"guard\":       \"${packageDetails.guards.packport}\",\r\n"+
        "      \"commands\":    [\r\n"+
        "        \"docker run -t -p  %PORT%:%PORT% -v \\\"%cwd%/pact/pacts/:/app/pact/pacts\\\" pactfoundation/pact-stub-server -p %PORT% -d pact/pacts\"\r\n"+
        "      ],\r\n"+
        "      \"env\":         {\r\n"+
        "        \"PORT\": \"${packageDetails.guards.packport}\"\r\n"+
        "      }\r\n"+
        "    },\r\n"+
        "    \"mvn\":                    {\r\n"+
        "      \"description\": \"generates the type script and java projects\",\r\n"+
        "      \"guard\":       \"${packageDetails.guards.mvn}\",\r\n"+
        "      \"commands\":    [\r\n"+
        "        {\r\n"+
        "          \"name\":    \"maven\",\r\n"+
        "          \"command\": \"mvn clean install\",\r\n"+
        "          \"status\":  true\r\n"+
        "        }\r\n"+
        "      ]\r\n"+
        "    }, \"copyPackFilesToCode\": {\r\n"+
        "      \"description\": \"copies all the tgz files to a code repo\",\r\n"+
        "      \"guard\":       \"${packageDetails.guards.publish}\",\r\n"+
        "      \"commands\":    [\r\n"+
        "        \"copy *.tgz ..\\\\..\\\\focusoncode\"\r\n"+
        "      ]\r\n"+
        "    }\r\n"+
        "  }\r\n"+
        "}"],
    ["laoban.json/react.laoban.json",
        "{\r\n"+
        "  \"templates\": {\r\n"+
        "    \"typescript_react\": \"@laoban@/templates/typescript_react\"\r\n"+
        "  },\r\n"+
        "  \"scripts\":   {\r\n"+
        "    \"run-react\": {\r\n"+
        "      \"description\": \"${packageManager} start for all  projects that have a port defined in package.details.json\",\r\n"+
        "      \"guard\":       \"${packageDetails.guards.port}\",\r\n"+
        "      \"commands\":    [\"${packageManager} start\"],\r\n"+
        "      \"env\":         {\"PORT\": \"${packageDetails.guards.port}\"}\r\n"+
        "    },\r\n"+
        "    \"ls-react\":  {\r\n"+
        "      \"description\": \"lists the package that have a port defined in package.details.json\",\r\n"+
        "      \"guard\":       \"${packageDetails.guards.port}\",\r\n"+
        "      \"commands\":    [\r\n"+
        "        \"js: '${packageDetails.name}'.padEnd(40)+ ' React ${packageDetails.guards.port} Java ${packageDetails.guards.javaPort}'\"\r\n"+
        "      ]\r\n"+
        "    }\r\n"+
        "  }\r\n"+
        "}\r\n"],
    ["laoban.json/springboot.laoban.json",
        "{\r\n"+
        "  \"scripts\": {\r\n"+
        "    \"run-api\": {\r\n"+
        "      \"description\": \"Runs the spring boot server (the jar must exist in /target...\",\r\n"+
        "      \"guard\":       \"${packageDetails.guards.javaPort}\",\r\n"+
        "      \"commands\":    [\r\n"+
        "        {\r\n"+
        "          \"name\":    \"run-java\",\r\n"+
        "          \"command\": \"java -jar  .\\\\target\\\\${packageDetails.name}-2.5.0.jar --server.port=${packageDetails.guards.javaPort}\"\r\n"+
        "        }\r\n"+
        "      ]\r\n"+
        "    },\r\n"+
        "    \"ls-api\":  {\r\n"+
        "      \"description\": \"Lists the spring boot servers and their port\",\r\n"+
        "      \"guard\":       \"${packageDetails.guards.javaPort}\",\r\n"+
        "      \"commands\":    [\r\n"+
        "        {\r\n"+
        "          \"name\":    \"echo-java\",\r\n"+
        "          \"command\": \"echo java -jar  .\\\\target\\\\${packageDetails.name}-2.5.0.jar --server.port=${packageDetails.guards.javaPort}\"\r\n"+
        "        }\r\n"+
        "      ]\r\n"+
        "    }\r\n"+
        "  }\r\n"+
        "}"],
    ["laoban.json/typescript.laoban.json",
        "{\r\n"+
        "  \"templates\": {\r\n"+
        "    \"typescript\": \"@laoban@/templates/typescript_405\"\r\n"+
        "  },\r\n"+
        "  \"scripts\":   {\r\n"+
        "    \"compile\":    {\r\n"+
        "      \"description\": \"Compiles the projects\",\r\n"+
        "      \"inLinksOrder\": true,\r\n"+
        "      \"guard\":       {\"value\": \"${packageDetails.guards.compile}\", \"default\": true},\r\n"+
        "      \"commands\":    [{\"name\": \"compile\", \"command\": \"tsc --noEmit false --outDir dist\", \"status\": true}]\r\n"+
        "    },\r\n"+
        "    \"ls-compile\": {\r\n"+
        "      \"description\": \"lists projects that will be compiled\",\r\n"+
        "      \"guard\":       \"${packageDetails.guards.compile}\",\r\n"+
        "      \"commands\":    [\"js:process.cwd()\"]\r\n"+
        "    }\r\n"+
        "  }\r\n"+
        "}"],
    ["laoban.json/typescript.publish.laoban.json",
        "{\r\n"+
        "  \"scripts\": {\r\n"+
        "    \"pack\":       {\r\n"+
        "      \"description\":  \"does everything for a publish except the actual 'npm publish'\",\r\n"+
        "      \"guard\":        \"${packageDetails.guards.publish}\",\r\n"+
        "      \"comment\":      \"why the --noEmit --outDir? Answer: using react_scripts we have to turn these off\",\r\n"+
        "      \"commands\":     [\r\n"+
        "        {\"name\": \"compile\", \"command\": \"tsc --noEmit false --outDir dist\", \"status\": true},\r\n"+
        "        {\"name\": \"pack\", \"command\": \"${packageManager} pack\", \"status\": true}\r\n"+
        "      ],\r\n"+
        "      \"inLinksOrder\": true\r\n"+
        "    },\r\n"+
        "    \"publish\":    {\r\n"+
        "      \"description\":  \"publishes the projects to npmjs\",\r\n"+
        "      \"guard\":        \"${packageDetails.guards.publish}\",\r\n"+
        "      \"commands\":     [\r\n"+
        "        {\"name\": \"compile\", \"command\": \"tsc --noEmit false --outDir dist\", \"status\": true},\r\n"+
        "        {\"name\": \"publish\", \"command\": \"${packageManager} publish --access public\", \"status\": true}\r\n"+
        "      ],\r\n"+
        "      \"inLinksOrder\": true, \"showShell\": true\r\n"+
        "    },\r\n"+
        "    \"ls-publish\": {\r\n"+
        "      \"description\": \"lists the projects that can be published\",\r\n"+
        "      \"guard\":       \"${packageDetails.guards.publish}\",\r\n"+
        "      \"commands\":    [\"js:process.cwd()\"], \"inLinksOrder\": true\r\n"+
        "    }\r\n"+
        "  }\r\n"+
        "}"],
    ["templates/javascript/.template.json",
        "{\r\n"+
        "  \"files\": {\r\n"+
        "    \"package.json\": {\"templated\": \"${}\", \"postProcess\": \"packageJson()\"},\r\n"+
        "    \"index.js\":     {\"sample\": true},\r\n"+
        "    \"src\": {\"sample\":  true, \"directory\":  {}}\r\n"+
        "  }\r\n"+
        "}\r\n"],
    ["templates/javascript/index.js",
        "//Your code goes here\r\n"+
        "\r\n"+
        "const replaceme = 'replace me';"],
    ["templates/javascript/package.json",
        "{\r\n"+
        "  \"name\":         \"${packageDetails.name}\",\r\n"+
        "  \"description\":  \"${packageDetails.description}\",\r\n"+
        "  \"version\":      \"${version}\",\r\n"+
        "  \"license\":      \"${properties.license}\",\r\n"+
        "  \"repository\":   \"${properties.repository}\",\r\n"+
        "  \"files\":        [\r\n"+
        "    \"dist/index.js\",\r\n"+
        "    \"dist/index.d.ts\",\r\n"+
        "    \"dist/src/\"\r\n"+
        "  ],\r\n"+
        "  \"main\":         \"index\",\r\n"+
        "  \"scripts\":      {\r\n"+
        "    \"test\":       \"jest --config jest.config.json\",\r\n"+
        "    \"test:watch\": \"npm run test -- --watch\"\r\n"+
        "  },\r\n"+
        "  \"browserslist\": {\r\n"+
        "    \"development\": [\r\n"+
        "      \"last 1 chrome version\",\r\n"+
        "      \"last 1 firefox version\",\r\n"+
        "      \"last 1 safari version\"\r\n"+
        "    ],\r\n"+
        "    \"production\":  [\r\n"+
        "      \">0.2%\",\r\n"+
        "      \"not dead\",\r\n"+
        "      \"not op_mini all\"\r\n"+
        "    ]\r\n"+
        "  }\r\n"+
        "}\r\n"],
    ["templates/springboot_302/.template.json",
        "{\r\n"+
        "  \"files\": {\r\n"+
        "    \"pom.xml\": {\r\n"+
        "      \"target\":      \"pom.xml\",\r\n"+
        "      \"templated\":   \"{{}}\",\r\n"+
        "      \"postProcess\": \"xmlMergeInto($mavenLinks,$packageDetails.mvn)\",\r\n"+
        "      \"xmlArrays\":   [\"project.dependencies.dependency\", \"project.dependencyManagement.dependencies.dependency\"]\r\n"+
        "    }\r\n"+
        "  }\r\n"+
        "}"],
    ["templates/springboot_302/pom.xml",
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\r\n"+
        "<project xmlns=\"http://maven.apache.org/POM/4.0.0\" xmlns:xsi=\"http://www.w3.org/2001/XMLSchema-instance\"\r\n"+
        "         xsi:schemaLocation=\"http://maven.apache.org/POM/4.0.0 https://maven.apache.org/xsd/maven-4.0.0.xsd\">\r\n"+
        "    <modelVersion>4.0.0</modelVersion>\r\n"+
        "    <parent>\r\n"+
        "        <groupId>org.springframework.boot</groupId>\r\n"+
        "        <artifactId>spring-boot-starter-parent</artifactId>\r\n"+
        "        <version>3.0.2</version>\r\n"+
        "        <relativePath/> <!-- lookup parent from repository -->\r\n"+
        "    </parent>\r\n"+
        "    <groupId>{{group|default(Set the group in laoban.json variables)}}</groupId>\r\n"+
        "    <artifactId>{{packageDetails.name}}</artifactId>\r\n"+
        "    <version>{{version}}</version>\r\n"+
        "    <name>{{packageDetails.name}}</name>\r\n"+
        "    <description>{{packageDetails.description}}</description>\r\n"+
        "    <properties>\r\n"+
        "        <java.version>17</java.version>\r\n"+
        "        <rest.assured.version>5.3.0</rest.assured.version>\r\n"+
        "        <hamcrest.version>2.2</hamcrest.version>\r\n"+
        "    </properties>\r\n"+
        "    <dependencies>\r\n"+
        "        <dependency>\r\n"+
        "            <groupId>org.springframework.boot</groupId>\r\n"+
        "            <artifactId>spring-boot-starter-web</artifactId>\r\n"+
        "        </dependency>\r\n"+
        "\r\n"+
        "        <dependency>\r\n"+
        "            <groupId>org.springframework.boot</groupId>\r\n"+
        "            <artifactId>spring-boot-starter-test</artifactId>\r\n"+
        "        </dependency>\r\n"+
        "    </dependencies>\r\n"+
        "\r\n"+
        "    <build>\r\n"+
        "        <plugins>\r\n"+
        "            <plugin>\r\n"+
        "                <artifactId>maven-surefire-plugin</artifactId>\r\n"+
        "                <version>${maven-surefire-plugin.version}</version>\r\n"+
        "                <configuration>\r\n"+
        "                    <systemPropertiesFile>src/test/resources/system_props.properties</systemPropertiesFile>\r\n"+
        "                </configuration>\r\n"+
        "            </plugin>\r\n"+
        "        </plugins>\r\n"+
        "    </build>\r\n"+
        "\r\n"+
        "</project>\r\n"],
    ["templates/typescript/.npmrc","//registry.npmjs.org/:_authToken=${NPM_TOKEN}"],
    ["templates/typescript/index.js",
        "//Often this will  be just a series of exports like\r\n"+
        "//export * from './src/..'\r\n"+
        "//In the meantime this is a placeholder for the real code\r\n"+
        "var replaceme = 'replace me';\r\n"],
    ["templates/typescript/index.ts",
        "//Often this will  be just a series of exports like\r\n"+
        "//export * from './src/..'\r\n"+
        "\r\n"+
        "//In the meantime this is a placeholder for the real code\r\n"+
        "const replaceme = 'replace me';"],
    ["templates/typescript/jest.config.json",
        "{\r\n"+
        "  \"transform\"           : {\r\n"+
        "    \"^.+\\\\.(ts|tsx)?$\": \"ts-jest\"\r\n"+
        "  },\r\n"+
        "  \"testRegex\"           : \"(/__tests__/.*|\\\\.(test|spec))\\\\.(ts|tsx|js)$\",\r\n"+
        "  \"moduleFileExtensions\": [\"ts\", \"tsx\", \"js\"],\r\n"+
        "  \"testPathIgnorePatterns\" : [\r\n"+
        "    \"<rootDir>/dist/\"\r\n"+
        "  ]\r\n"+
        "}"],
    ["templates/typescript_405/.template.json",
        "{\r\n"+
        "  \"parent\":           [{\"src\": \"@laoban@/templates/javascript\", \"delete\": [\"index.js\"]}],\r\n"+
        "  \"defaultSrcPrefix\": \"@laoban@/templates/typescript\",\r\n"+
        "  \"description\":      \"This is the template for typescript\",\r\n"+
        "  \"documentation\":    \"\",\r\n"+
        "  \"repository\":       \"\",\r\n"+
        "  \"files\":            {\r\n"+
        "    \".npmrc\":           {\"postProcess\": \"checkEnv(NPM_TOKEN)\"},\r\n"+
        "    \"jest.config.json\": {},\r\n"+
        "    \"tsconfig.json\":    {\"file\": \"./tsconfig.json\"},\r\n"+
        "    \"index.ts\":         {\"sample\": true},\r\n"+
        "    \"package.json\":     {\r\n"+
        "      \"file\":            \"./package.json\",\r\n"+
        "      \"template\":        \"${}\",\r\n"+
        "      \"mergeWithParent\": \"json\",\r\n"+
        "      \"postProcess\":     \"packageJson(@laoban@/templates/javascript/package.json)\"\r\n"+
        "    }\r\n"+
        "  }\r\n"+
        "}\r\n"],
    ["templates/typescript_405/package.json",
        "{\r\n"+
        "  \"main\": \"dist/index\",\r\n"+
        "  \"types\": \"dist/index\",\r\n"+
        "  \"devDependencies\": {\r\n"+
        "    \"typescript\": \"^4.0.5\",\r\n"+
        "    \"@types/node\": \"^14.14.7\",\r\n"+
        "    \"@types/jest\": \"^26.0.15\",\r\n"+
        "    \"@testing-library/jest-dom\": \"^5.11.5\",\r\n"+
        "    \"@testing-library/user-event\": \"^12.2.0\",\r\n"+
        "    \"jest\": \"^26.6.0\",\r\n"+
        "    \"ts-jest\": \"^26.4.4\"\r\n"+
        "  }\r\n"+
        "}\r\n"],
    ["templates/typescript_405/tsconfig.json",
        "{\r\n"+
        "  \"compilerOptions\": {\r\n"+
        "    \"module\": \"commonjs\",\r\n"+
        "    \"target\": \"es6\",\r\n"+
        "    \"outDir\": \"./dist\",\r\n"+
        "    \"moduleResolution\": \"bundler\",\r\n"+
        "    \"declaration\": true,\r\n"+
        "    \"allowJs\": false,\r\n"+
        "    \"skipLibCheck\": true,\r\n"+
        "    \"esModuleInterop\": true\r\n"+
        "  },\r\n"+
        "  \"include\": [\"src/**/*.ts\", \"index.ts\"],\r\n"+
        "  \"exclude\": [\"dist/**/*.ts\", \"node_modules\"]\r\n"+
        "}"],
    ["templates/typescript_react/.template.json",
        "{\r\n"+
        "  \"parent\": \"@laoban@/templates/typescript_405\",\r\n"+
        "  \"files\":  {\r\n"+
        "    \"package.json\": {\"template\": \"${}\", \"postProcess\": \"packageJson()\"}\r\n"+
        "  }\r\n"+
        "}"],
    ["templates/typescript_react/babel.config.json",
        "{\r\n"+
        "  \"presets\": [\r\n"+
        "    \"@babel/preset-env\",\r\n"+
        "    \"@babel/react\", [\r\n"+
        "      \"@babel/typescript\",\r\n"+
        "      {\r\n"+
        "        \"isTSX\"        : true,\r\n"+
        "        \"allExtensions\": true\r\n"+
        "      }\r\n"+
        "    ]\r\n"+
        "  ]\r\n"+
        "}\r\n"],
    ["templates/typescript_react/package.json",
        "{\r\n"+
        "  \"dependencies\": {\r\n"+
        "    \"react\": \"16.14.0\",\r\n"+
        "    \"react-dom\": \"16.14.0\",\r\n"+
        "    \"react-scripts\": \"4.0.3\"\r\n"+
        "  }\r\n"+
        "}\r\n"],
    ["templates/typescript_react/tsconfig.json",
        "{\r\n"+
        "  \"compilerOptions\": {\r\n"+
        "    \"module\":           \"commonjs\",\r\n"+
        "    \"target\":           \"es6\",\r\n"+
        "    \"outDir\":           \"./dist\",\r\n"+
        "    \"moduleResolution\": \"node\",\r\n"+
        "    \"declaration\":      true,\r\n"+
        "    \"allowJs\":          false,\r\n"+
        "    \"skipLibCheck\":     true,\r\n"+
        "    \"esModuleInterop\":  true\r\n"+
        "  },\r\n"+
        "  \"include\":         [\"src/**/*.ts\", \"index.ts\"],\r\n"+
        "  \"exclude\":         [\"dist/**/*.ts\", \"node_modules\"]\r\n"+
        "}"],
]);
