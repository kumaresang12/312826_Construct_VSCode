output "state_bucket_name" {
  description = "Pass this into every environment's backend.tf as the S3 bucket"
  value       = aws_s3_bucket.tofu_state.bucket
}

output "lock_table_name" {
  description = "Pass this into every environment's backend.tf as the DynamoDB table"
  value       = aws_dynamodb_table.tofu_lock.name
}
