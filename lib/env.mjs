// Настройки из файла .env в корне проекта (ключи API, пароль админки и т. д.).
// Импортируйте этот модуль первым — до модулей, которые читают process.env.
// Переменные, уже заданные в окружении, файл не перекрывает.
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const ENV_FILE = fileURLToPath(new URL("../.env", import.meta.url));
if (existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);
