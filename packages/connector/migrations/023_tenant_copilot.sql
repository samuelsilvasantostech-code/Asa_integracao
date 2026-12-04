-- Copilot de agendamento (modo assistido): ligado por clínica na página de implantação. A Kentro só lê os
-- campos de configuração do manifest na instalação, então a chave fica aqui e vai à extensão por /v1/capacidades.
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS copilot boolean NOT NULL DEFAULT false;
