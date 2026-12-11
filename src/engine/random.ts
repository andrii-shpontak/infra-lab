export interface Random {
  id(): string;
  secret(length: number): string;
}
